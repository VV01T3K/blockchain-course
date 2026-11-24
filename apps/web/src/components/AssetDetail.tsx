import { type ReactNode, useCallback, useEffect, useState } from "react";
import {
  type Asset,
  type Endpoint,
  type EndpointComparison,
  type HistoryEntry,
  type Registry,
  assetIdToUuid,
  compareEndpoints,
  describeError,
  readHistory,
  withFailover,
} from "../lib/chain.ts";
import { endpointHost } from "../lib/config.ts";
import { assetName, formatDateTime, shortHash, shortUuid } from "../lib/format.ts";
import type { KeyStore } from "../lib/identities.ts";
import { AddressText, CopyButton, Section, StatusBadge } from "./common.tsx";

type Props = {
  registry: Registry;
  /** The block the contract was deployed in. */
  deploymentBlock: bigint;
  endpoints: Endpoint[];
  asset: Asset;
  keys: KeyStore;
  /** Changes whenever the app has re-read the chain. */
  revision: number;
  onClose: () => void;
};

type Loaded<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "error"; message: string };

/** One license, read separately from every endpoint, plus its full history. */
export function AssetDetail({ registry, deploymentBlock, endpoints, asset, keys, revision, onClose }: Props) {
  const [comparison, setComparison] = useState<Loaded<EndpointComparison>>({ state: "loading" });
  const [history, setHistory] = useState<Loaded<HistoryEntry[]>>({ state: "loading" });
  const name = assetName(asset);
  const uuid = assetIdToUuid(asset.id);

  // The two reads are independent: one failing does not hide the other.
  const load = useCallback(() => {
    compareEndpoints(registry, endpoints, asset.id, deploymentBlock).then(
      (value) => setComparison({ state: "ready", value }),
      (error) => setComparison({ state: "error", message: describeError(error) }),
    );
    withFailover(registry, endpoints, (client) => readHistory(client, registry, asset.id)).then(
      ({ value }) => setHistory({ state: "ready", value }),
      (error) => setHistory({ state: "error", message: describeError(error) }),
    );
  }, [registry, endpoints, asset.id, deploymentBlock]);

  // Read again whenever the app has re-read the chain (`revision` changes).
  useEffect(load, [load, revision]);

  const party = (address: `0x${string}` | null) => <AddressText address={address} keys={keys} />;

  return (
    <Section
      title={`${name} details`}
      className="detail"
      actions={
        <>
          <button type="button" onClick={load}>
            Refresh
          </button>
          <button type="button" className="link" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      <dl className="facts">
        <div>
          <dt>UUID</dt>
          <dd className="address">
            <code>{uuid}</code>
            <CopyButton text={uuid} what={`UUID of ${name}`} />
          </dd>
        </div>
        <div>
          <dt>Owner</dt>
          <dd>{party(asset.owner)}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            <StatusBadge status={asset.status} />
          </dd>
        </div>
      </dl>

      {comparison.state === "loading" ? (
        <p className="empty" role="status">
          Reading {name} from each endpoint…
        </p>
      ) : comparison.state === "error" ? (
        <p className="notice error" role="alert">
          Could not compare endpoints: {comparison.message}
        </p>
      ) : (
        <Comparison comparison={comparison.value} latestAsset={asset} party={party} />
      )}

      <h3>History</h3>
      {history.state === "loading" ? (
        <p className="empty" role="status">
          Reading history…
        </p>
      ) : history.state === "error" ? (
        <p className="notice error" role="alert">
          Could not read the history: {history.message}
        </p>
      ) : history.value.length === 0 ? (
        <p className="empty">No transactions recorded for this license.</p>
      ) : (
        <div className="scroll">
          <table className="data stack">
            <thead>
              <tr>
                <th scope="col" className="num">
                  Op
                </th>
                <th scope="col">Type</th>
                <th scope="col">License</th>
                <th scope="col">From</th>
                <th scope="col">To</th>
                <th scope="col">Time</th>
              </tr>
            </thead>
            <tbody>
              {history.value.map((entry) => (
                <tr key={String(entry.opId)}>
                  <td className="num" data-label="Op">{String(entry.opId)}</td>
                  <td data-label="Type">{entry.type}</td>
                  <td data-label="License">
                    <code title={assetIdToUuid(entry.assetId)}>{shortUuid(entry.assetId)}</code>
                  </td>
                  <td data-label="From">{entry.from ? party(entry.from) : <span className="muted">none</span>}</td>
                  <td data-label="To">{entry.to ? party(entry.to) : <span className="muted">none</span>}</td>
                  <td className="num" data-label="Time">{formatDateTime(entry.timestamp * 1000)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function EndpointName({ endpoint }: { endpoint: Endpoint }) {
  return (
    <>
      {endpoint.name}
      <div className="hint">{endpointHost(endpoint.url)}</div>
    </>
  );
}

function Comparison({
  comparison,
  latestAsset,
  party,
}: {
  comparison: EndpointComparison;
  latestAsset: Asset;
  party: (address: `0x${string}` | null) => ReactNode;
}) {
  const { views, sharedFinalized } = comparison;

  const seenLatestUrls = new Set<string>();
  const latestAnswers = views.flatMap((v) => {
    if ("error" in v.latest) return [];
    const key = v.endpoint.url.trim().replace(/\/+$/, "");
    if (seenLatestUrls.has(key)) return [];
    seenLatestUrls.add(key);
    return [v.latest.asset ? `${v.latest.asset.owner}|${v.latest.asset.status}` : "none"];
  });
  const latestVerdict =
    latestAnswers.length < 2 ? "single" : new Set(latestAnswers).size === 1 ? "agree" : "disagree";

  const sharedAnswers = sharedFinalized?.readings.flatMap((r) => ("error" in r.reading ? [] : [r.reading])) ?? [];
  const finalizedAsset = sharedAnswers[0]?.asset ?? null;
  const finalizedMatchesLatest =
    finalizedAsset !== null &&
    finalizedAsset.owner === latestAsset.owner &&
    finalizedAsset.status === latestAsset.status;

  const state = (asset: Asset | null, missing: string) =>
    asset ? (
      <>
        <td data-label="Owner">{party(asset.owner)}</td>
        <td data-label="Status">
          <StatusBadge status={asset.status} />
        </td>
      </>
    ) : (
      <td colSpan={2} className="muted">
        {missing}
      </td>
    );

  return (
    <>
      <h3>Latest</h3>
      <div className="scroll">
        <table className="data stack">
          <thead>
            <tr>
              <th scope="col">Endpoint</th>
              <th scope="col" className="num">
                Block
              </th>
              <th scope="col">Owner</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {views.map((view) => (
              <tr key={view.endpoint.id}>
                <th scope="row">
                  <EndpointName endpoint={view.endpoint} />
                </th>
                {"error" in view.latest ? (
                  <td colSpan={3} className="bad">
                    {view.latest.error}
                  </td>
                ) : (
                  <>
                    <td className="num" data-label="Block">{String(view.latest.blockNumber)}</td>
                    {state(view.latest.asset, "not found")}
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {latestVerdict === "agree" ? (
        <p className="notice ok">All {latestAnswers.length} endpoints report the same owner and status.</p>
      ) : latestVerdict === "disagree" ? (
        <p className="notice error" role="alert">
          Endpoints report different owners or statuses. One may be a block behind; refresh in a few seconds.
        </p>
      ) : (
        <p className="notice">Only one endpoint answered, so there is nothing to compare.</p>
      )}

      <h3>Finalized</h3>
      <div className="scroll">
        <table className="data stack">
          <thead>
            <tr>
              <th scope="col">Endpoint</th>
              <th scope="col" className="num">
                Finalized block
              </th>
              <th scope="col">Block hash</th>
              <th scope="col">Owner</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {views.map((view) => (
              <tr key={view.endpoint.id}>
                <th scope="row">
                  <EndpointName endpoint={view.endpoint} />
                </th>
                {"error" in view.finalized ? (
                  <td colSpan={4} className="bad">
                    {view.finalized.error}
                  </td>
                ) : (
                  <>
                    <td className="num" data-label="Finalized block">{String(view.finalized.blockNumber)}</td>
                    <td data-label="Block hash">
                      <span className="address">
                        <code title={view.finalized.blockHash}>{shortHash(view.finalized.blockHash)}</code>
                        <CopyButton
                          text={view.finalized.blockHash}
                          what={`hash of finalized block ${view.finalized.blockNumber} from ${view.endpoint.name}`}
                        />
                      </span>
                    </td>
                    {state(view.finalized.asset, "not issued yet at this block")}
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sharedFinalized === null ? (
        <p className="notice">Fewer than two independent endpoints report a finalized block, so there is nothing to compare.</p>
      ) : sharedFinalized.status === "incomplete" ? (
        <p className="notice">
          Fewer than two endpoints answered at finalized block {String(sharedFinalized.blockNumber)}; refresh to confirm
          finalized agreement.
        </p>
      ) : sharedFinalized.status === "agree" && finalizedMatchesLatest ? (
        <p className="notice ok">
          At finalized block {String(sharedFinalized.blockNumber)}, all {sharedAnswers.length} endpoints that answered
          agree on block hash, owner and status (matches latest).
        </p>
      ) : sharedFinalized.status === "agree" ? (
        <p className="notice">
          At finalized block {String(sharedFinalized.blockNumber)}, all {sharedAnswers.length} endpoints that answered
          agree, but the latest state has not finalized yet. Wait for the next finalized epoch and refresh.
        </p>
      ) : (
        <div className="notice error" role="alert">
          <p>
            At finalized block {String(sharedFinalized.blockNumber)}, the endpoints do not agree:
          </p>
          <ul>
            {sharedFinalized.readings.map(({ endpoint, reading }) => (
              <li key={endpoint.id}>
                {endpoint.name}:{" "}
                {"error" in reading ? (
                  reading.error
                ) : (
                  <>
                    hash <code title={reading.blockHash}>{shortHash(reading.blockHash)}</code>,{" "}
                    {reading.asset ? (
                      <>
                        {party(reading.asset.owner)} {reading.asset.status}
                      </>
                    ) : (
                      "not issued yet"
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
