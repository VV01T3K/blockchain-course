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
import type { Addresses } from "../lib/identities.ts";
import { AddressText, CopyButton, Section, StatusBadge } from "./common.tsx";

type Props = {
  registry: Registry;
  deploymentBlock: bigint;
  endpoints: Endpoint[];
  asset: Asset;
  addresses: Addresses;
  revision: number;
  onClose: () => void;
};

type Loaded<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "error"; message: string };

export function AssetDetail({ registry, deploymentBlock, endpoints, asset, addresses, revision, onClose }: Props) {
  const [comparison, setComparison] = useState<Loaded<EndpointComparison>>({ state: "loading" });
  const [history, setHistory] = useState<Loaded<HistoryEntry[]>>({ state: "loading" });
  const name = assetName(asset);
  const uuid = assetIdToUuid(asset.id);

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

  useEffect(load, [load, revision]);

  const party = (address: `0x${string}` | null) => <AddressText address={address} addresses={addresses} />;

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
        <Comparison comparison={comparison.value} party={party} />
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

function Agreement({ answers, what }: { answers: string[]; what: string }) {
  if (answers.length < 2) return <p className="notice">Only one endpoint answered, so there is nothing to compare.</p>;
  return new Set(answers).size === 1 ? (
    <p className="notice ok">
      All {answers.length} endpoints report the same {what}.
    </p>
  ) : (
    <p className="notice error" role="alert">
      The endpoints report different {what}. One may be behind; refresh in a few seconds.
    </p>
  );
}

function Comparison({
  comparison,
  party,
}: {
  comparison: EndpointComparison;
  party: (address: `0x${string}` | null) => ReactNode;
}) {
  const { latest, finalized } = comparison;
  const key = (asset: Asset | null) => (asset ? `${asset.owner}|${asset.status}` : "none");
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
            {latest.map(({ endpoint, reading }) => (
              <tr key={endpoint.id}>
                <th scope="row">
                  <EndpointName endpoint={endpoint} />
                </th>
                {"error" in reading ? (
                  <td colSpan={3} className="bad">
                    {reading.error}
                  </td>
                ) : (
                  <>
                    <td className="num" data-label="Block">{String(reading.blockNumber)}</td>
                    {state(reading.asset, "not found")}
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Agreement
        answers={latest.flatMap(({ reading }) => ("error" in reading ? [] : [key(reading.asset)]))}
        what="owner and status"
      />

      <h3>Finalized{finalized ? ` (block ${finalized.blockNumber})` : ""}</h3>
      {finalized === null ? (
        <p className="notice">No endpoint reported a finalized block.</p>
      ) : (
        <>
          <div className="scroll">
            <table className="data stack">
              <thead>
                <tr>
                  <th scope="col">Endpoint</th>
                  <th scope="col">Block hash</th>
                  <th scope="col">Owner</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {finalized.readings.map(({ endpoint, reading }) => (
                  <tr key={endpoint.id}>
                    <th scope="row">
                      <EndpointName endpoint={endpoint} />
                    </th>
                    {"error" in reading ? (
                      <td colSpan={3} className="bad">
                        {reading.error}
                      </td>
                    ) : (
                      <>
                        <td data-label="Block hash">
                          <span className="address">
                            <code title={reading.blockHash}>{shortHash(reading.blockHash)}</code>
                            <CopyButton
                              text={reading.blockHash}
                              what={`hash of block ${finalized.blockNumber} from ${endpoint.name}`}
                            />
                          </span>
                        </td>
                        {state(reading.asset, "not issued yet at this block")}
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Agreement
            answers={finalized.readings.flatMap(({ reading }) =>
              "error" in reading ? [] : [`${reading.blockHash}|${key(reading.asset)}`],
            )}
            what="block hash, owner and status"
          />
        </>
      )}
    </>
  );
}
