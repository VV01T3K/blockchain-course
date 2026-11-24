import { useState } from "react";
import type { Hex } from "viem";
import type { PreparedItem } from "../App.tsx";
import {
  type Asset,
  type Endpoint,
  type Operation,
  type Registry,
  describeError,
  signOperation,
  unsignedOperation,
  withFailover,
} from "../lib/chain.ts";
import { assetName, describeOperation, describeOutcome, formatTime, shortHash } from "../lib/format.ts";
import { type KeyStore, ROLES, type Role, accountOf, addressOf, displayAddress } from "../lib/identities.ts";
import { CopyButton, OutcomeBadge, Section } from "./common.tsx";

type Props = {
  registry: Registry;
  endpoints: Endpoint[];
  assets: Asset[];
  keys: KeyStore;
  items: PreparedItem[];
  setItems: (next: PreparedItem[] | ((previous: PreparedItem[]) => PreparedItem[])) => void;
  onSend: (itemId: string, endpointId: string) => Promise<void>;
};

type Signer = Role | "nobody";

/**
 * Sign an operation now and send it later, unchanged, through a chosen
 * endpoint. This is what the authorization, replay and conflict tests need.
 */
export function PreparedPanel({ registry, endpoints, assets, keys, items, setItems, onSend }: Props) {
  const [kind, setKind] = useState<"transfer" | "redeem">("transfer");
  const [assetId, setAssetId] = useState<Hex | "">("");
  const [recipient, setRecipient] = useState<Role>("Bob");
  const [signer, setSigner] = useState<Signer>("Alice");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [via, setVia] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState<Record<string, boolean>>({});

  const asset = assets.find((a) => a.id === assetId) ?? assets.at(-1) ?? null;
  const defaultEndpoint = endpoints[0]?.id ?? "";
  const endpointOf = (itemId: string) => via[itemId] ?? defaultEndpoint;
  const checkedIds = items.filter((item) => checked[item.id]).map((item) => item.id);

  const prepare = async () => {
    setError(null);
    if (!asset) return setError("Issue a license first.");
    const to = addressOf(keys, recipient);
    if (kind === "transfer" && !to) return setError(`${recipient} has no key yet.`);
    const operation: Operation =
      kind === "transfer" && to
        ? { kind: "transfer", assetId: asset.id, to }
        : { kind: "redeem", assetId: asset.id };

    setBusy(true);
    try {
      const { value: transaction } = await withFailover(registry, endpoints, (client) => {
        if (signer === "nobody") return unsignedOperation(client, registry, asset.owner, operation);
        const account = accountOf(keys, signer);
        if (!account) throw new Error(`${signer} has no key yet.`);
        return signOperation(client, registry, account, operation);
      });
      const title = `${describeOperation(operation, assets, keys)}, ${
        signer === "nobody" ? "no signature" : `signed by ${signer}`
      }`;
      setItems((previous) => [
        ...previous,
        { id: crypto.randomUUID(), createdAt: Date.now(), title, transaction, attempts: [] },
      ]);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      title="Signed operations"
      hint="Sign an operation without sending it. The exact signed bytes are kept here and can be sent later, more than once, through any endpoint."
    >
      <div className="row form">
        <label>
          Operation
          <select value={kind} onChange={(e) => setKind(e.target.value as "transfer" | "redeem")}>
            <option value="transfer">Transfer</option>
            <option value="redeem">Redeem</option>
          </select>
        </label>
        <label>
          License
          <select value={asset?.id ?? ""} onChange={(e) => setAssetId(e.target.value as Hex)}>
            {assets.length === 0 ? <option value="">none</option> : null}
            {assets.map((a) => (
              <option key={a.id} value={a.id}>
                {assetName(a)} (owner {displayAddress(keys, a.owner)})
              </option>
            ))}
          </select>
        </label>
        {kind === "transfer" ? (
          <label>
            To
            <select value={recipient} onChange={(e) => setRecipient(e.target.value as Role)}>
              {ROLES.map((role) => (
                <option key={role} value={role}>
                  {role}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label>
          Signed by
          <select value={signer} onChange={(e) => setSigner(e.target.value as Signer)}>
            {ROLES.map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
            <option value="nobody">Nobody (no signature)</option>
          </select>
        </label>
        <button type="button" className="primary" onClick={prepare} disabled={busy || !asset}>
          {busy ? "Signing…" : "Sign, do not send"}
        </button>
      </div>
      {error ? <p className="notice error">{error}</p> : null}

      {items.length === 0 ? (
        <p className="hint">Nothing prepared yet.</p>
      ) : (
        <>
          <ul className="prepared">
            {items.map((item, index) => {
              const tx = item.transaction;
              return (
                <li key={item.id}>
                  <div className="row between">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={Boolean(checked[item.id])}
                        onChange={(e) => setChecked((c) => ({ ...c, [item.id]: e.target.checked }))}
                        aria-label={`Select prepared operation ${index + 1}`}
                      />
                      <strong>
                        #{index + 1} {item.title}
                      </strong>
                    </label>
                    <button
                      type="button"
                      className="link"
                      onClick={() => setItems((previous) => previous.filter((p) => p.id !== item.id))}
                    >
                      Remove
                    </button>
                  </div>
                  <p className="hint">
                    Prepared {formatTime(item.createdAt)} · on behalf of {displayAddress(keys, tx.from)} ·
                    account nonce {tx.nonce}
                    {tx.hash ? (
                      <>
                        {" "}
                        · transaction id <code title={tx.hash}>{shortHash(tx.hash)}</code>
                      </>
                    ) : null}
                  </p>
                  {tx.predictedRejection ? (
                    <p className="hint">Dry run predicts a rejection: {tx.predictedRejection}</p>
                  ) : null}
                  <details>
                    <summary>Exact bytes ({(tx.raw.length - 2) / 2} bytes)</summary>
                    <textarea readOnly value={tx.raw} rows={4} aria-label="Signed transaction bytes" />
                    <CopyButton text={tx.raw} label="Copy bytes" />
                  </details>
                  <div className="row">
                    <select
                      value={endpointOf(item.id)}
                      onChange={(e) => setVia((v) => ({ ...v, [item.id]: e.target.value }))}
                      aria-label={`Endpoint for prepared operation ${index + 1}`}
                    >
                      {endpoints.map((endpoint) => (
                        <option key={endpoint.id} value={endpoint.id}>
                          via {endpoint.name}
                          {endpoint.enabled ? "" : " (switched off)"}
                        </option>
                      ))}
                    </select>
                    <button type="button" onClick={() => onSend(item.id, endpointOf(item.id))}>
                      {item.attempts.length === 0 ? "Send" : "Send the same bytes again"}
                    </button>
                  </div>
                  {item.attempts.length > 0 ? (
                    <ol className="attempts">
                      {item.attempts.map((attempt) => (
                        <li key={attempt.time}>
                          <OutcomeBadge outcome={attempt.outcome} /> {formatTime(attempt.time)} via{" "}
                          {attempt.endpoint}
                          {attempt.outcome ? <> — {describeOutcome(attempt.outcome)}</> : null}
                        </li>
                      ))}
                    </ol>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <div className="row">
            <button
              type="button"
              disabled={checkedIds.length < 2}
              onClick={() => {
                for (const id of checkedIds) void onSend(id, endpointOf(id));
              }}
            >
              Send the {checkedIds.length || ""} selected at the same time
            </button>
            <span className="hint">
              Select two or more. Each goes through the endpoint chosen on its row.
            </span>
          </div>
        </>
      )}
    </Section>
  );
}
