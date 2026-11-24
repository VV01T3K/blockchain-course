import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Address, Hex } from "viem";
import { hardhat } from "viem/chains";
import { AccountsPanel } from "./components/AccountsPanel.tsx";
import { AssetDetail } from "./components/AssetDetail.tsx";
import { AssetsPanel, type Lookup } from "./components/AssetsPanel.tsx";
import { EndpointsPanel } from "./components/EndpointsPanel.tsx";
import { LogPanel } from "./components/LogPanel.tsx";
import { PreparedPanel } from "./components/PreparedPanel.tsx";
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
  resolveTransaction,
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
  accountOf,
  addressOf,
  roleOf,
  sanitizeKeyStore,
  shortAddress,
} from "./lib/identities.ts";
import { type Attempt, type LogEntry, NOT_SENT, type PreparedItem, asArray } from "./lib/records.ts";
import { usePersistentState } from "./lib/storage.ts";

export type EndpointStatus = { blockNumber: bigint } | EndpointError;

/** An endpoint known to serve another chain is shown but never used. */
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

  const [keys, setKeys] = usePersistentState<KeyStore>(KEYS_STORAGE_KEY, {}, sanitizeKeyStore);
  const [actor, setActor] = usePersistentState<Role>("asset-registry:actor", "Alice", sanitizeRole);
  const [log, setLog] = usePersistentState<LogEntry[]>(`${namespace}:log`, [], asArray);
  const [prepared, setPrepared] = usePersistentState<PreparedItem[]>(`${namespace}:prepared`, [], asArray);

  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [issuer, setIssuer] = useState<Address | null>(null);
  const [balances, setBalances] = useState<Partial<Record<Role, bigint>>>({});
  const [endpointStatus, setEndpointStatus] = useState<Record<string, EndpointStatus>>(props.initialEndpointErrors);
  const [selected, setSelected] = useState<Hex | null>(null);
  const [revision, setRevision] = useState(0);
  const [busyAssets, setBusyAssets] = useState<ReadonlySet<Hex>>(new Set());

  /** Endpoints validated for this chain (wrong-chain RPCs stay visible in EndpointsPanel, not in routing). */
  const usableEndpoints = useMemo(
    () => endpoints.filter((e) => !onOtherChain(endpointStatus[e.id])),
    [endpoints, endpointStatus],
  );

  // Kept in a ref so the polling loop can resolve pending broadcasts without restarting on every log update.
  const pendingRef = useRef({ log, prepared });
  pendingRef.current = { log, prepared };

  /** Log entries and attempts this page is following itself, so reload recovery leaves them alone. */
  const following = useRef(new Set<string>());

  // On mount, mark anything that was never broadcast before a reload as failed.
  useEffect(() => {
    setLog((entries) => entries.map((e) => (e.outcome || e.sent ? e : { ...e, outcome: NOT_SENT })));
    setPrepared((items) =>
      items.map((item) => ({
        ...item,
        attempts: item.attempts.map((a) => (a.outcome || a.sent ? a : { ...a, outcome: NOT_SENT })),
      })),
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
            const address = addressOf(keys, role);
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

    // Look up transactions that were broadcast before a reload (or timed out) and are still unresolved.
    const unresolved = (outcome: Outcome | null) => !outcome || (outcome.outcome === "FAILED" && outcome.pending === true);
    const { log: entries, prepared: items } = pendingRef.current;
    const jobs: Promise<void>[] = [];
    for (const entry of entries) {
      if (!unresolved(entry.outcome) || !entry.sent || following.current.has(entry.id)) continue;
      const sent = entry.sent;
      jobs.push(
        resolveTransaction(registry, validated, sent.hash, { from: sent.from, nonce: sent.nonce }).then((outcome) => {
          if (outcome) setLog((list) => list.map((e) => (e.id === entry.id ? { ...e, outcome } : e)));
        }),
      );
    }
    for (const item of items) {
      const tx = item.transaction;
      for (const attempt of item.attempts) {
        if (!unresolved(attempt.outcome) || !attempt.sent || !tx.hash || following.current.has(attempt.id)) continue;
        jobs.push(
          resolveTransaction(registry, validated, tx.hash, { from: tx.from, nonce: tx.nonce }).then((outcome) => {
            if (outcome) setAttempt(item.id, attempt.id, { outcome });
          }),
        );
      }
    }
    void Promise.allSettled(jobs);
  }, [registry, endpoints, keys]);

  // Poll while the page is visible; catch up as soon as it is shown again.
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

  // ------------------------------------------------------------ sending

  const addLog = (entry: Omit<LogEntry, "id" | "time" | "outcome">): string => {
    const id = crypto.randomUUID();
    setLog((entries) => [{ ...entry, id, time: Date.now(), outcome: null }, ...entries].slice(0, 200));
    return id;
  };
  const updateLog = (id: string, change: Partial<LogEntry>) =>
    setLog((entries) => entries.map((e) => (e.id === id ? { ...e, ...change } : e)));

  /** Transactions from one account run sequentially so nonces do not collide. */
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

  /** Sign an operation as `role` and send it, following it to its block. */
  const runOperation = async (role: Role, operation: Operation) => {
    const logId = addLog({
      actor: role,
      text: describeOperation(operation, assets ?? [], keys),
      assetId: operation.assetId,
    });
    following.current.add(logId);
    markBusy(operation.assetId, true);
    try {
      const account = accountOf(keys, role);
      if (!account) {
        updateLog(logId, { outcome: { outcome: "FAILED", reason: `${role} has no key in this browser`, hash: null } });
        return;
      }
      const { outcome } = await inQueue(account.address, () =>
        executeOperation(registry, usableEndpoints, account, operation, {
          onBroadcast: (sent) => updateLog(logId, { sent }),
        }),
      );
      updateLog(logId, { outcome });
    } finally {
      following.current.delete(logId);
      markBusy(operation.assetId, false);
    }
    await refresh();
  };

  const fundAmount = isLocal ? "1" : "0.01";

  /** Send ETH from the issuer to cover a user's fees. */
  const fund = async (role: Role, value: bigint) => {
    const to = addressOf(keys, role);
    const logId = addLog({ actor: "Issuer", text: `SEND ${fundAmount} ETH to ${role} for fees` });
    following.current.add(logId);
    try {
      const from = accountOf(keys, "Issuer");
      if (!from || !to) {
        updateLog(logId, {
          outcome: { outcome: "FAILED", reason: "the Issuer or the recipient has no key in this browser", hash: null },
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
      following.current.delete(logId);
    }
    await refresh();
  };

  /** Send already-signed bytes through one chosen endpoint. */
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
              attempts: [...p.attempts, { id: attemptId, time: Date.now(), endpoint: endpoint.name, outcome: null, sent: false }],
            },
      ),
    );
    const logId = addLog({
      actor: tx.signer ? (roleOf(keys, tx.signer) ?? shortAddress(tx.signer)) : "Unsigned",
      text: item.title,
      assetId: tx.operation.assetId,
    });
    following.current.add(logId);
    following.current.add(attemptId);
    try {
      const outcome = await sendPrepared(registry, [endpoint], tx, {
        onBroadcast: (sent) => {
          setAttempt(itemId, attemptId, { sent: true });
          updateLog(logId, { sent });
        },
      });
      setAttempt(itemId, attemptId, { outcome });
      updateLog(logId, { outcome });
    } finally {
      following.current.delete(logId);
      following.current.delete(attemptId);
    }
    await refresh();
  };

  /** T2: read one license straight from its UUID, without the list. */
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

  // ------------------------------------------------------------ layout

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
              const hasKey = Boolean(keys[role]);
              const balance = balances[role];
              const pending = pendingBy(role);
              const cue = !hasKey ? "no key" : balance === 0n ? "no ETH" : pending ? `${pending} pending` : formatEth(balance);
              return (
                <label key={role} className={!hasKey || balance === 0n ? "warn" : ""}>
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
              keys={keys}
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
                keys={keys}
                revision={revision}
                onClose={() => setSelected(null)}
              />
            ) : null}
            <PreparedPanel
              registry={registry}
              endpoints={usableEndpoints}
              assets={assets ?? []}
              keys={keys}
              actor={actor}
              items={prepared}
              setItems={setPrepared}
              onSend={sendItem}
            />
          </div>
          <div className="col">
            <LogPanel registry={registry} entries={log} setEntries={setLog} />
            <AccountsPanel
              keys={keys}
              setKeys={setKeys}
              balances={balances}
              issuer={issuer}
              isLocal={isLocal}
              registry={registry}
              fundAmount={fundAmount}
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
    </>
  );
}
