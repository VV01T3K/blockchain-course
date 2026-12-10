import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Address, type Hex, parseEther } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import { AccountsPanel } from "./components/AccountsPanel.tsx";
import { AssetDetail } from "./components/AssetDetail.tsx";
import { AssetsPanel, type Lookup } from "./components/AssetsPanel.tsx";
import { EndpointsPanel } from "./components/EndpointsPanel.tsx";
import { LogPanel } from "./components/LogPanel.tsx";
import { PreparedPanel } from "./components/PreparedPanel.tsx";
import { UnlockDialog } from "./components/UnlockDialog.tsx";
import { CopyButton, ExternalLink } from "./components/common.tsx";
import {
  type Asset,
  type Endpoint,
  type Operation,
  type Outcome,
  type Registry,
  clientFor,
  describeError,
  executeOperation,
  listAssets,
  readAsset,
  readIssuer,
  readOwner,
  sendEth,
  sendPrepared,
  uuidToAssetId,
  withFailover,
} from "./lib/chain.ts";
import { type Connection, type Deployment, type EndpointError, connect, defaultEndpoints } from "./lib/config.ts";
import { describeOperation, explorerLink, formatEth } from "./lib/format.ts";
import {
  KEYS_STORAGE_KEY,
  type KeyStore,
  ROLES,
  type Role,
  accountFromKey,
  addressOf,
  roleOf,
  shortAddress,
} from "./lib/identities.ts";
import { type Vault, addressesOf, isProtected, sanitizeVault } from "./lib/vault.ts";
import { type Attempt, type LogEntry, type PreparedItem, RELOADED, asArray } from "./lib/records.ts";
import { usePersistentState } from "./lib/storage.ts";

export type EndpointStatus = { blockNumber: bigint } | EndpointError;

const onOtherChain = (status: EndpointStatus | undefined) => Boolean(status && "error" in status && status.wrongChain);

type Theme = "light" | "dark";
const sanitizeTheme = (value: unknown): Theme => (value === "light" ? "light" : "dark");
const sanitizeRole = (value: unknown): Role => (ROLES.includes(value as Role) ? (value as Role) : "Alice");

function ThemeToggle() {
  const [theme, setTheme] = usePersistentState<Theme>("asset-registry:theme", "dark", sanitizeTheme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const dark = theme === "dark";
  return (
    <button type="button" className="theme" aria-pressed={dark} onClick={() => setTheme(dark ? "light" : "dark")}>
      Dark theme
    </button>
  );
}

export function App() {
  const defaults = useMemo(() => defaultEndpoints(), []);
  const storageKey = `asset-registry:endpoints:${defaults.map((e) => e.url).join(",")}`;
  const [endpoints, setEndpoints] = usePersistentState<Endpoint[]>(storageKey, defaults, (v) =>
    Array.isArray(v) && v.length > 0 ? (v as Endpoint[]) : defaults,
  );
  const [connection, setConnection] = useState<Connection | null>(null);

  const urls = endpoints.map((e) => `${e.url}|${e.enabled}`).join(",");
  useEffect(() => {
    let cancelled = false;
    connect(endpoints).then((result) => {
      if (cancelled) return;
      // Keep working with the known contract if a later reconnect fails.
      setConnection((previous) => (result.ok || !previous?.ok ? result : previous));
    });
    return () => {
      cancelled = true;
    };
  }, [urls]);

  if (!connection) {
    return (
      <main className="page">
        <p className="notice" role="status">
          Connecting to the endpoints…
        </p>
      </main>
    );
  }
  if (!connection.ok) {
    return (
      <main className="page narrow">
        <header className="bar">
          <h1>Software License Registry</h1>
          <ThemeToggle />
        </header>
        <p className="notice error" role="alert">
          {connection.error}
        </p>
        <EndpointsPanel
          endpoints={endpoints}
          setEndpoints={setEndpoints}
          status={connection.endpointErrors}
          defaults={defaults}
        />
      </main>
    );
  }
  return (
    <Workspace
      key={`${connection.registry.chain.id}:${connection.registry.address}`}
      registry={connection.registry}
      deployment={connection.deployment}
      initialEndpointErrors={connection.endpointErrors}
      endpoints={endpoints}
      setEndpoints={setEndpoints}
      defaults={defaults}
    />
  );
}

const USERS = ROLES.filter((role) => role !== "Issuer");

function Workspace(props: {
  registry: Registry;
  deployment: Deployment;
  initialEndpointErrors: Record<string, EndpointError>;
  endpoints: Endpoint[];
  setEndpoints: (next: Endpoint[] | ((previous: Endpoint[]) => Endpoint[])) => void;
  defaults: Endpoint[];
}) {
  const { registry, endpoints, setEndpoints } = props;
  const namespace = `asset-registry:${registry.chain.id}:${registry.address}`;
  const isLocal = registry.chain.id === hardhat.id;

  const [vault, setVault] = usePersistentState<Vault>(KEYS_STORAGE_KEY, {}, sanitizeVault);
  const addresses = useMemo(() => addressesOf(vault), [vault]);
  // Unlocked keys live only here, in memory; a reload locks them all again.
  const [unlocked, setUnlockedState] = useState<KeyStore>({});
  const unlockedRef = useRef<KeyStore>({});
  const setUnlocked = (change: (previous: KeyStore) => KeyStore) => {
    unlockedRef.current = change(unlockedRef.current);
    setUnlockedState(unlockedRef.current);
  };
  const vaultRef = useRef(vault);
  vaultRef.current = vault;
  const [asking, setAsking] = useState<{ role: Role; done: (key: Hex | null) => void } | null>(null);
  const prompts = useRef<Promise<unknown>>(Promise.resolve());

  // The account to sign with: asks for the user's password when the key is locked.
  const signerFor = (role: Role): Promise<PrivateKeyAccount | null> => {
    const ask = async (): Promise<PrivateKeyAccount | null> => {
      const stored = vaultRef.current[role];
      if (!stored) return null;
      if (!isProtected(stored)) return accountFromKey(stored.plain);
      const known = unlockedRef.current[role];
      if (known) return accountFromKey(known);
      const key = await new Promise<Hex | null>((done) => setAsking({ role, done }));
      setAsking(null);
      if (!key) return null;
      setUnlocked((previous) => ({ ...previous, [role]: key }));
      return accountFromKey(key);
    };
    // One password prompt at a time.
    const next = prompts.current.then(ask, ask);
    prompts.current = next.catch(() => undefined);
    return next;
  };
  const missingSigner = (role: Role) =>
    vault[role] ? `cancelled: ${role}'s password was not entered` : `${role} has no key in this browser`;
  const [actor, setActor] = usePersistentState<Role>("asset-registry:actor", "Alice", sanitizeRole);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [prepared, setPrepared] = usePersistentState<PreparedItem[]>(`${namespace}:prepared`, [], asArray);

  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [issuer, setIssuer] = useState<Address | null>(null);
  const [balances, setBalances] = useState<Partial<Record<Role, bigint>>>({});
  const [endpointStatus, setEndpointStatus] = useState<Record<string, EndpointStatus>>(props.initialEndpointErrors);
  const [selected, setSelected] = useState<Hex | null>(null);
  const [revision, setRevision] = useState(0);
  const [busyAssets, setBusyAssets] = useState<ReadonlySet<Hex>>(new Set());

  const usableEndpoints = useMemo(
    () => endpoints.filter((e) => !onOtherChain(endpointStatus[e.id])),
    [endpoints, endpointStatus],
  );

  useEffect(() => {
    setPrepared((items) =>
      items.map((item) => ({ ...item, attempts: item.attempts.map((a) => (a.outcome ? a : { ...a, outcome: RELOADED })) })),
    );
  }, []);

  const setAttempt = (itemId: string, attemptId: string, change: Partial<Attempt>) =>
    setPrepared((items) =>
      items.map((p) =>
        p.id !== itemId ? p : { ...p, attempts: p.attempts.map((a) => (a.id === attemptId ? { ...a, ...change } : a)) },
      ),
    );

  const refresh = useCallback(async () => {
    const status: Record<string, EndpointStatus> = {};
    await Promise.all(
      endpoints.map(async (endpoint) => {
        if (!endpoint.enabled) return;
        try {
          const client = clientFor(registry, endpoint);
          const [chainId, blockNumber] = await Promise.all([
            client.getChainId(),
            client.getBlockNumber({ cacheTime: 0 }),
          ]);
          status[endpoint.id] =
            chainId === registry.chain.id
              ? { blockNumber }
              : { error: `serves chain ${chainId}, expected ${registry.chain.id}`, wrongChain: true };
        } catch (error) {
          status[endpoint.id] = { error: describeError(error) };
        }
      }),
    );
    setEndpointStatus(status);

    const validated = endpoints.filter((e) => !onOtherChain(status[e.id]));

    try {
      const { value } = await withFailover(registry, validated, async (client) => {
        const [list, onChainIssuer, ...amounts] = await Promise.all([
          listAssets(client, registry),
          readIssuer(client, registry),
          ...ROLES.map((role) => {
            const address = addressOf(addresses, role);
            return address ? client.getBalance({ address }) : null;
          }),
        ]);
        return { list, onChainIssuer, amounts };
      });
      setAssets(value.list);
      setIssuer(value.onChainIssuer);
      setBalances(
        Object.fromEntries(ROLES.flatMap((role, i) => (value.amounts[i] === null ? [] : [[role, value.amounts[i]]]))),
      );
      setLoadError(null);
    } catch (error) {
      setLoadError(describeError(error));
    }
    setRevision((n) => n + 1);
  }, [registry, endpoints, addresses]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, isLocal ? 4_000 : 15_000);
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, isLocal]);

  const addLog = (entry: Omit<LogEntry, "id" | "time" | "outcome">): string => {
    const id = crypto.randomUUID();
    setLog((entries) => [{ ...entry, id, time: Date.now(), outcome: null }, ...entries].slice(0, 200));
    return id;
  };
  const updateLog = (id: string, change: Partial<LogEntry>) =>
    setLog((entries) => entries.map((e) => (e.id === id ? { ...e, ...change } : e)));

  const queues = useRef(new Map<string, Promise<unknown>>());
  const inQueue = <T,>(account: string, task: () => Promise<T>): Promise<T> => {
    const previous = queues.current.get(account) ?? Promise.resolve();
    const next = previous.then(task, task);
    queues.current.set(
      account,
      next.catch(() => undefined),
    );
    return next;
  };

  const markBusy = (assetId: Hex, busy: boolean) => {
    setBusyAssets((previous) => {
      const next = new Set(previous);
      if (busy) next.add(assetId);
      else next.delete(assetId);
      return next;
    });
  };

  const runOperation = async (role: Role, operation: Operation) => {
    const logId = addLog({
      actor: role,
      text: describeOperation(operation, assets ?? [], addresses),
      assetId: operation.assetId,
    });
    markBusy(operation.assetId, true);
    try {
      const account = await signerFor(role);
      if (!account) {
        updateLog(logId, { outcome: { outcome: "FAILED", reason: missingSigner(role), hash: null } });
        return;
      }
      const { outcome } = await inQueue(account.address, () =>
        executeOperation(registry, usableEndpoints, account, operation, {
          onBroadcast: (sent) => updateLog(logId, { sent }),
        }),
      );
      updateLog(logId, { outcome });
    } finally {
      markBusy(operation.assetId, false);
    }
    await refresh();
  };

  const fundAmount = isLocal ? "1" : "0.01";
  // Below this an account cannot pay the fees for the demo's transactions.
  const lowBalance = parseEther(isLocal ? "0.1" : "0.001");
  const isLow = (balance: bigint | undefined) => balance !== undefined && balance < lowBalance;

  const fund = async (role: Role, value: bigint) => {
    const to = addressOf(addresses, role);
    const logId = addLog({ actor: "Issuer", text: `SEND ${fundAmount} ETH to ${role} for fees` });
    try {
      const from = to ? await signerFor("Issuer") : null;
      if (!from || !to) {
        updateLog(logId, {
          outcome: { outcome: "FAILED", reason: to ? missingSigner("Issuer") : `${role} has no key in this browser`, hash: null },
        });
        return;
      }
      const outcome = await inQueue(from.address, () =>
        sendEth(registry, usableEndpoints, from, to, value, {
          onBroadcast: (sent) => updateLog(logId, { sent }),
        }),
      );
      updateLog(logId, { outcome });
    } finally {
    }
    await refresh();
  };

  const sendItem = async (itemId: string, endpointId: string) => {
    const endpoint = usableEndpoints.find((e) => e.id === endpointId);
    const item = prepared.find((p) => p.id === itemId);
    if (!endpoint?.enabled || !item) return;
    const tx = item.transaction;

    const attemptId = crypto.randomUUID();
    setPrepared((list) =>
      list.map((p) =>
        p.id !== itemId
          ? p
          : {
              ...p,
              attempts: [...p.attempts, { id: attemptId, time: Date.now(), endpoint: endpoint.name, outcome: null }],
            },
      ),
    );
    const logId = addLog({
      actor: tx.signer ? (roleOf(addresses, tx.signer) ?? shortAddress(tx.signer)) : "Unsigned",
      text: item.title,
      assetId: tx.operation.assetId,
    });
    try {
      const outcome = await sendPrepared(registry, [endpoint], tx, {
        onBroadcast: (sent) => updateLog(logId, { sent }),
      });
      setAttempt(itemId, attemptId, { outcome });
      updateLog(logId, { outcome });
    } finally {
    }
    await refresh();
  };

  const lookup = async (uuid: string): Promise<Lookup> => {
    let assetId: Hex;
    try {
      assetId = uuidToAssetId(uuid);
    } catch {
      return { kind: "invalid" };
    }
    try {
      const { value, endpoint } = await withFailover(registry, usableEndpoints, async (client) => {
        const [owner, asset] = await Promise.all([
          readOwner(client, registry, assetId),
          readAsset(client, registry, assetId),
        ]);
        return { owner, asset };
      });
      if (!value.owner || !value.asset) return { kind: "missing", assetId };
      return { kind: "found", owner: value.owner, asset: value.asset, endpoint: endpoint.name };
    } catch (error) {
      return { kind: "error", message: describeError(error) };
    }
  };

  const selectedAsset = assets?.find((a) => a.id === selected) ?? null;
  const contractLink = explorerLink(registry, "address", registry.address);
  const pendingBy = (role: Role) => log.filter((e) => !e.outcome && e.actor === role).length;

  return (
    <>
      <header className="bar sticky">
        <div className="brand">
          <h1>Software License Registry</h1>
          <p className="meta">
            <span>
              {registry.chain.name} ({registry.chain.id})
            </span>
            <span className="address">
              Contract{" "}
              <ExternalLink href={contractLink}>
                <code title={registry.address}>{shortAddress(registry.address)}</code>
              </ExternalLink>
              <CopyButton text={registry.address} what="contract address" />
            </span>
          </p>
        </div>
        <fieldset className="signer">
          <legend>Sign transfer &amp; redeem as</legend>
          <div className="segmented">
            {ROLES.map((role) => {
              const hasKey = Boolean(addresses[role]);
              const balance = balances[role];
              const pending = pendingBy(role);
              const cue = !hasKey ? "no key" : isLow(balance) ? "needs ETH" : pending ? `${pending} pending` : formatEth(balance);
              return (
                <label key={role} className={!hasKey || isLow(balance) ? "warn" : ""}>
                  <input
                    type="radio"
                    name="actor"
                    value={role}
                    checked={actor === role}
                    onChange={() => setActor(role)}
                  />
                  <span className="who">{role}</span>
                  <span className="cue">{cue}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <ThemeToggle />
      </header>

      <main className="page">
        {loadError ? (
          <p className="notice error" role="alert">
            Cannot read the contract: {loadError}
          </p>
        ) : null}

        <div className="grid">
          <div className="col">
            <AssetsPanel
              assets={assets}
              addresses={addresses}
              actor={actor}
              selected={selected}
              busy={busyAssets}
              log={log}
              onSelect={setSelected}
              onRun={runOperation}
              onLookup={lookup}
            />
            {selectedAsset ? (
              <AssetDetail
                key={selectedAsset.id}
                registry={registry}
                deploymentBlock={BigInt(props.deployment.blockNumber)}
                endpoints={usableEndpoints}
                asset={selectedAsset}
                addresses={addresses}
                revision={revision}
                onClose={() => setSelected(null)}
              />
            ) : null}
            <PreparedPanel
              registry={registry}
              endpoints={usableEndpoints}
              assets={assets ?? []}
              addresses={addresses}
              actor={actor}
              items={prepared}
              setItems={setPrepared}
              onSend={sendItem}
              signerFor={signerFor}
            />
          </div>
          <div className="col">
            <LogPanel registry={registry} entries={log} setEntries={setLog} />
            <AccountsPanel
              vault={vault}
              setVault={setVault}
              unlocked={unlocked}
              onUnlock={(role) => void signerFor(role)}
              onRemember={(role, key) => setUnlocked((previous) => ({ ...previous, [role]: key }))}
              onLock={(role) =>
                setUnlocked((previous) => {
                  const next = { ...previous };
                  delete next[role];
                  return next;
                })
              }
              balances={balances}
              issuer={issuer}
              isLocal={isLocal}
              registry={registry}
              fundAmount={fundAmount}
              lowBalance={lowBalance}
              users={USERS}
              onFund={fund}
            />
            <EndpointsPanel
              endpoints={endpoints}
              setEndpoints={setEndpoints}
              status={endpointStatus}
              defaults={props.defaults}
            />
          </div>
        </div>
      </main>
      {asking ? (
        <UnlockDialog
          role={asking.role}
          stored={vault[asking.role]!}
          onDone={asking.done}
        />
      ) : null}
    </>
  );
}
