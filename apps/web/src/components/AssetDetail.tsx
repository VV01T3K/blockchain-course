import { useCallback, useEffect, useState } from "react";
import {
  type Asset,
  type Endpoint,
  type EndpointView,
  type HistoryEntry,
  type Registry,
  assetIdToUuid,
  compareEndpoints,
  describeError,
  readHistory,
  withFailover,
} from "../lib/chain.ts";
import { endpointHost } from "../lib/config.ts";
import { assetName, formatTime, shortHash } from "../lib/format.ts";
import { type KeyStore, displayAddress } from "../lib/identities.ts";
import { Section, StatusBadge } from "./common.tsx";

type Props = {
  registry: Registry;
  endpoints: Endpoint[];
  asset: Asset;
  keys: KeyStore;
  /** Changes whenever the app has re-read the chain. */
  revision: number;
  onClose: () => void;
};

/** One asset, read separately from every endpoint, plus its full history. */
export function AssetDetail({ registry, endpoints, asset, keys, revision, onClose }: Props) {
  const [views, setViews] = useState<EndpointView[] | null>(null);
  const [history, setHistory] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [nextViews, nextHistory] = await Promise.all([
        compareEndpoints(registry, endpoints, asset.id),
        withFailover(registry, endpoints, (client) => readHistory(client, registry, asset.id)),
      ]);
      setViews(nextViews);
      setHistory(nextHistory.value);
      setError(null);
    } catch (e) {
      setError(describeError(e));
    }
  }, [registry, endpoints, asset.id]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload whenever the app re-reads the chain
  useEffect(() => {
    void load();
  }, [load, revision]);

  const answers = (views ?? []).flatMap((v) =>
    "error" in v.latest || !v.latest.asset ? [] : [`${v.latest.asset.owner}|${v.latest.asset.status}`],
  );
  const agree = answers.length > 1 && new Set(answers).size === 1;
  const disagree = new Set(answers).size > 1;

  return (
    <Section
      title={`${assetName(asset)} — details`}
      hint={
        <>
          UUID <code>{assetIdToUuid(asset.id)}</code>
        </>
      }
      actions={
        <>
          <button type="button" onClick={load}>
            Read again
          </button>
          <button type="button" className="link" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {error ? <p className="notice error">{error}</p> : null}

      <h3>State on each endpoint</h3>
      <p className="hint">
        Each row is a separate read from a different server. "Final" is the newest block the network
        can no longer change.
      </p>
      {views === null ? (
        <p className="hint">Reading…</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>Newest block</th>
                <th>Owner</th>
                <th>Status</th>
                <th>Final block</th>
                <th>Owner at final</th>
                <th>Status at final</th>
              </tr>
            </thead>
            <tbody>
              {views.map((view) => (
                <tr key={view.endpoint.id}>
                  <td>
                    {view.endpoint.name}
                    <div className="hint">{endpointHost(view.endpoint.url)}</div>
                  </td>
                  {"error" in view.latest ? (
                    <td colSpan={3} className="bad">
                      {view.latest.error}
                    </td>
                  ) : (
                    <>
                      <td>{String(view.latest.blockNumber)}</td>
                      <td>{view.latest.asset ? displayAddress(keys, view.latest.asset.owner) : "not found"}</td>
                      <td>{view.latest.asset ? <StatusBadge status={view.latest.asset.status} /> : "—"}</td>
                    </>
                  )}
                  {"error" in view.finalized ? (
                    <td colSpan={3} className="bad">
                      {view.finalized.error}
                    </td>
                  ) : (
                    <>
                      <td>
                        {String(view.finalized.blockNumber)}
                        <div className="hint">
                          <code title={view.finalized.blockHash}>{shortHash(view.finalized.blockHash)}</code>
                        </div>
                      </td>
                      <td>
                        {view.finalized.asset
                          ? displayAddress(keys, view.finalized.asset.owner)
                          : "not issued yet"}
                      </td>
                      <td>
                        {view.finalized.asset ? <StatusBadge status={view.finalized.asset.status} /> : "—"}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {agree ? <p className="notice ok">All endpoints report the same owner and status.</p> : null}
      {disagree ? (
        <p className="notice error">
          Endpoints report different states. One may be a block behind; read again in a few seconds.
        </p>
      ) : null}

      <h3>History</h3>
      {history === null ? (
        <p className="hint">Reading…</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Operation id</th>
                <th>Type</th>
                <th>License</th>
                <th>From</th>
                <th>To</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {history.map((entry) => (
                <tr key={String(entry.opId)}>
                  <td>{String(entry.opId)}</td>
                  <td>{entry.type}</td>
                  <td>
                    <code title={assetIdToUuid(entry.assetId)}>{assetIdToUuid(entry.assetId).slice(0, 8)}…</code>
                  </td>
                  <td>{displayAddress(keys, entry.from)}</td>
                  <td>{displayAddress(keys, entry.to)}</td>
                  <td>{formatTime(entry.timestamp * 1000)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
