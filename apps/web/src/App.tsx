import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Address, Hex } from "viem";
import { AccountsPanel } from "./components/AccountsPanel.tsx";
import { AssetDetail } from "./components/AssetDetail.tsx";
import { AssetsPanel } from "./components/AssetsPanel.tsx";
import { EndpointsPanel } from "./components/EndpointsPanel.tsx";
import { LogPanel } from "./components/LogPanel.tsx";
import { PreparedPanel } from "./components/PreparedPanel.tsx";
import { ExternalLink } from "./components/common.tsx";
import {
  type Asset,
  type Endpoint,
  type Operation,
  type Outcome,
  type PreparedTransaction,
  type Registry,
  clientFor,
  describeError,
  executeOperation,
  listAssets,
  readIssuer,
  sendEth,
  sendPrepared,
  withFailover,
} from "./lib/chain.ts";
import { type Connection, connect, defaultEndpoints } from "./lib/config.ts";
import { describeOperation, explorerLink } from "./lib/format.ts";
import { KEYS_STORAGE_KEY, type KeyStore, ROLES, type Role, accountOf, addressOf } from "./lib/identities.ts";
import { usePersistentState } from "./lib/storage.ts";

export type LogEntry = {
  id: string;
  time: number;
  actor: string;
  text: string;
  /** null while the operation is still in progress. */
  outcome: Outcome | null;
};

export type PreparedItem = {
  id: string;
  createdAt: number;
  title: string;
  transaction: PreparedTransaction;
  attempts: { time: number; endpoint: string; outcome: Outcome | null }[];
};

export type EndpointStatus = { blockNumber: bigint } | { error: string };

/** Changes when the endpoints in .env change, so stale saved settings are dropped. */
function settingsVersion(endpoints: Endpoint[]): string {
  let hash = 0;
  for (const char of endpoints.map((e) => e.url).join("|")) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return (hash >>> 0).toString(36);
}

export function App() {
  const defaults = useMemo(defaultEndpoints, []);
  const [endpoints, setEndpoints] = usePersistentState<Endpoint[]>(
    `asset-registry:endpoints:${settingsVersion(defaults)}`,
    defaults,
  );
  const [connection, setConnection] = useState<Connection | null>(null);

  const urls = endpoints.map((e) => `${e.url}|${e.enabled}`).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: reconnect only when URLs or switches change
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

  if (!connection) return <main className="page"><p className="notice">Connecting…</p></main>;
  if (!connection.ok) {
    return (
      <main className="page">
        <h1>Software License Registry</h1>
        <p className="notice error">{connection.error}</p>
        <EndpointsPanel endpoints={endpoints} setEndpoints={setEndpoints} status={{}} defaults={defaults} />
      </main>
    );
  }
  return (
    <Workspace
      key={`${connection.registry.chain.id}:${connection.registry.address}`}
      registry={connection.registry}
      endpoints={endpoints}
      setEndpoints={setEndpoints}
      defaults={defaults}
    />
  );
}

function Workspace(props: {
  registry: Registry;
  endpoints: Endpoint[];
  setEndpoints: (next: Endpoint[] | ((previous: Endpoint[]) => Endpoint[])) => void;
  defaults: Endpoint[];
}) {
  const { registry, endpoints, setEndpoints } = props;
  const namespace = `asset-registry:${registry.chain.id}:${registry.address}`;
  const isLocal = registry.chain.id === 31337;

  const [keys, setKeys] = usePersistentState<KeyStore>(KEYS_STORAGE_KEY, {});
  const [actor, setActor] = usePersistentState<Role>("asset-registry:actor", "Alice");
  const [log, setLog] = usePersistentState<LogEntry[]>(`${namespace}:log`, []);
  const [prepared, setPrepared] = usePersistentState<PreparedItem[]>(`${namespace}:prepared`, []);

  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [issuer, setIssuer] = useState<Address | null>(null);
  const [balances, setBalances] = useState<Partial<Record<Role, bigint>>>({});
  const [endpointStatus, setEndpointStatus] = useState<Record<string, EndpointStatus>>({});
  const [selected, setSelected] = useState<Hex | null>(null);
  const [revision, setRevision] = useState(0);

  // The latest values, for callbacks that outlive a render.
  const live = useRef({ endpoints, keys, assets });
  live.current = { endpoints, keys, assets };

  // Anything still "pending" when the page loads was interrupted by a reload.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per contract
  useEffect(() => {
    const interrupted: Outcome = {
      outcome: "FAILED",
      reason: "the page was reloaded before the result arrived; check the license's state",
      hash: null,
    };
    setLog((entries) => entries.map((e) => (e.outcome ? e : { ...e, outcome: interrupted })));
    setPrepared((items) =>
      items.map((item) => ({
        ...item,
        attempts: item.attempts.map((a) => (a.outcome ? a : { ...a, outcome: interrupted })),
      })),
    );
  }, []);

  const refresh = useCallback(async () => {
    const { endpoints: current, keys: currentKeys } = live.current;

    const status: Record<string, EndpointStatus> = {};
    await Promise.all(
      current.map(async (endpoint) => {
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
              : { error: `serves chain ${chainId}, expected ${registry.chain.id}` };
        } catch (error) {
          status[endpoint.id] = { error: describeError(error) };
        }
      }),
    );
    setEndpointStatus(status);

    try {
      const { value } = await withFailover(registry, current, async (client) => {
        const [list, onChainIssuer, ...amounts] = await Promise.all([
          listAssets(client, registry),
          readIssuer(client, registry),
          ...ROLES.map((role) => {
            const address = addressOf(currentKeys, role);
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
  }, [registry]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: also refresh when keys or endpoints change
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, isLocal ? 4_000 : 15_000);
    return () => clearInterval(timer);
  }, [refresh, isLocal, keys, endpoints]);

  const addLog = useCallback(
    (actorName: string, text: string): string => {
      const id = crypto.randomUUID();
      setLog((entries) => [{ id, time: Date.now(), actor: actorName, text, outcome: null }, ...entries].slice(0, 200));
      return id;
    },
    [setLog],
  );
  const finishLog = useCallback(
    (id: string, outcome: Outcome) => {
      setLog((entries) => entries.map((e) => (e.id === id ? { ...e, outcome } : e)));
    },
    [setLog],
  );

  /** Sign an operation as `role` and send it. */
  const runOperation = useCallback(
    async (role: Role, operation: Operation) => {
      const { endpoints: current, keys: currentKeys, assets: currentAssets } = live.current;
      const id = addLog(role, describeOperation(operation, currentAssets ?? [], currentKeys));
      const account = accountOf(currentKeys, role);
      if (!account) {
        finishLog(id, { outcome: "FAILED", reason: `${role} has no key in this browser yet`, hash: null });
        return;
      }
      const { outcome } = await executeOperation(registry, current, account, operation);
      finishLog(id, outcome);
      await refresh();
    },
    [registry, addLog, finishLog, refresh],
  );

  /** Send ETH from the issuer to cover another user's fees. */
  const fund = useCallback(
    async (role: Role, value: bigint, label: string) => {
      const { endpoints: current, keys: currentKeys } = live.current;
      const id = addLog("Issuer", `SEND ${label} to ${role} for fees`);
      const from = accountOf(currentKeys, "Issuer");
      const to = addressOf(currentKeys, role);
      if (!from || !to) {
        finishLog(id, { outcome: "FAILED", reason: "the issuer or the recipient has no key yet", hash: null });
        return;
      }
      finishLog(id, await sendEth(registry, current, from, to, value));
      await refresh();
    },
    [registry, addLog, finishLog, refresh],
  );

  /** Send already-signed bytes through one chosen endpoint. */
  const sendItem = useCallback(
    async (itemId: string, endpointId: string) => {
      const { endpoints: current } = live.current;
      const endpoint = current.find((e) => e.id === endpointId);
      const item = prepared.find((p) => p.id === itemId);
      if (!endpoint || !item) return;

      const time = Date.now();
      const setAttempt = (outcome: Outcome | null) =>
        setPrepared((items) =>
          items.map((p) =>
            p.id !== itemId
              ? p
              : {
                  ...p,
                  attempts: [
                    ...p.attempts.filter((a) => a.time !== time),
                    { time, endpoint: endpoint.name, outcome },
                  ],
                },
          ),
        );
      setAttempt(null);
      const logId = addLog(item.transaction.signer ? "Prepared" : "Unsigned", `${item.title} — sent via ${endpoint.name}`);
      const outcome = await sendPrepared(registry, [endpoint], item.transaction);
      setAttempt(outcome);
      finishLog(logId, outcome);
      await refresh();
    },
    [registry, prepared, setPrepared, addLog, finishLog, refresh],
  );

  const selectedAsset = assets?.find((a) => a.id === selected) ?? null;
  const contractLink = explorerLink(registry, "address", registry.address);

  return (
    <main className="page">
      <header className="top">
        <div>
          <h1>Software License Registry</h1>
          <p className="hint">
            {registry.chain.name} (chain {registry.chain.id}) · contract{" "}
            <ExternalLink href={contractLink}>
              <code>{registry.address}</code>
            </ExternalLink>
          </p>
        </div>
        <div className="actor">
          <span className="hint">Acting as</span>
          <div className="segmented" role="radiogroup" aria-label="Acting as">
            {ROLES.map((role) => (
              <button
                key={role}
                type="button"
                role="radio"
                aria-checked={actor === role}
                className={actor === role ? "on" : ""}
                onClick={() => setActor(role)}
              >
                {role}
              </button>
            ))}
          </div>
        </div>
      </header>

      {loadError ? <p className="notice error">Cannot read the chain: {loadError}</p> : null}

      <div className="grid">
        <div className="col">
          <AssetsPanel
            assets={assets}
            keys={keys}
            actor={actor}
            selected={selected}
            onSelect={setSelected}
            onRun={runOperation}
          />
          {selectedAsset ? (
            <AssetDetail
              key={selectedAsset.id}
              registry={registry}
              endpoints={endpoints}
              asset={selectedAsset}
              keys={keys}
              revision={revision}
              onClose={() => setSelected(null)}
            />
          ) : null}
          <PreparedPanel
            registry={registry}
            endpoints={endpoints}
            assets={assets ?? []}
            keys={keys}
            items={prepared}
            setItems={setPrepared}
            onSend={sendItem}
          />
        </div>
        <div className="col">
          <LogPanel registry={registry} entries={log} onClear={() => setLog([])} />
          <AccountsPanel
            keys={keys}
            setKeys={setKeys}
            balances={balances}
            issuer={issuer}
            isLocal={isLocal}
            registry={registry}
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
  );
}
