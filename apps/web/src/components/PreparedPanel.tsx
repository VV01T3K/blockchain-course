import { useEffect, useState } from "react";
import type { Address, Hex } from "viem";
import {
  type Asset,
  type Endpoint,
  type Operation,
  type Registry,
  describeError,
  recoverSigner,
  signOperation,
  unsignedOperation,
  withFailover,
} from "../lib/chain.ts";
import { assetName, describeOperation, describeOutcome, formatTime, shortHash } from "../lib/format.ts";
import { type KeyStore, ROLES, type Role, accountOf, addressOf } from "../lib/identities.ts";
import type { PreparedItem } from "../lib/records.ts";
import { AddressText, CopyButton, OutcomeBadge, Section } from "./common.tsx";

type Props = {
  registry: Registry;
  endpoints: Endpoint[];
  assets: Asset[];
  keys: KeyStore;
  /** Who signs transfer and redeem elsewhere in the app; the default signer here. */
  actor: Role;
  items: PreparedItem[];
  setItems: (next: PreparedItem[] | ((previous: PreparedItem[]) => PreparedItem[])) => void;
  onSend: (itemId: string, endpointId: string) => Promise<void>;
};

type Signer = Role | "nobody";

/**
 * Sign a transaction now and send the exact bytes later, through a chosen
 * endpoint. This is what the authorization, replay and conflict tests need.
 */
export function PreparedPanel(props: Props) {
  const { endpoints, items, setItems, onSend, keys } = props;
  const [via, setVia] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState<Record<string, boolean>>({});

  const enabled = endpoints.filter((e) => e.enabled);
  // By default items alternate between the enabled endpoints, so two
  // conflicting transactions go out through different ones.
  const endpointOf = (itemId: string) => {
    const chosen = via[itemId];
    if (chosen && endpoints.some((e) => e.id === chosen)) return chosen;
    const index = items.findIndex((i) => i.id === itemId);
    return enabled[index % Math.max(enabled.length, 1)]?.id ?? endpoints[0]?.id ?? "";
  };
  const endpointById = (id: string) => endpoints.find((e) => e.id === id);

  // Items that use the same account nonce: only one of them can ever be included.
  const nonceGroups = new Map<string, number[]>();
  items.forEach((item, index) => {
    const key = `${item.transaction.from}|${item.transaction.nonce}`;
    nonceGroups.set(key, [...(nonceGroups.get(key) ?? []), index + 1]);
  });
  const twinsOf = (item: PreparedItem, number: number) =>
    (nonceGroups.get(`${item.transaction.from}|${item.transaction.nonce}`) ?? []).filter((n) => n !== number);

  const selected = items.filter((item) => checked[item.id]);
  const selectedEndpoints = selected.map((item) => endpointOf(item.id));
  const offSelected = selectedEndpoints.some((id) => !endpointById(id)?.enabled);
  const sameEndpoint = selected.length >= 2 && new Set(selectedEndpoints).size === 1;

  return (
    <Section
      title="Prepared transactions"
      hint="Sign now, send the exact bytes later through any endpoint, as often as you like."
      actions={
        items.length > 0 ? (
          <button
            type="button"
            className="link"
            onClick={() => {
              if (confirm("Delete all prepared transactions? Their signed bytes cannot be recovered.")) setItems([]);
            }}
          >
            Clear
          </button>
        ) : null
      }
    >
      <PrepareForm {...props} />

      {items.length === 0 ? (
        <p className="empty">Nothing prepared yet. Sign a transfer above to keep its bytes here.</p>
      ) : (
        <>
          <ol className="prepared">
            {items.map((item, index) => {
              const number = index + 1;
              const tx = item.transaction;
              const twins = twinsOf(item, number);
              const endpointId = endpointOf(item.id);
              const endpoint = endpointById(endpointId);
              const sending = item.attempts.some((a) => !a.outcome);
              return (
                <li key={item.id} className={twins.length > 0 ? "twin" : ""}>
                  <div className="row between">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={Boolean(checked[item.id])}
                        onChange={(e) => setChecked((c) => ({ ...c, [item.id]: e.target.checked }))}
                      />
                      <span>
                        <span className="num">#{number}</span> {item.title}
                      </span>
                    </label>
                    <button
                      type="button"
                      className="link"
                      aria-label={`Remove prepared transaction #${number}`}
                      onClick={() => {
                        if (confirm(`Delete prepared transaction #${number}? Its signed bytes cannot be recovered.`)) {
                          setItems((previous) => previous.filter((p) => p.id !== item.id));
                        }
                      }}
                    >
                      Remove
                    </button>
                  </div>
                  <dl className="facts compact">
                    <div>
                      <dt>Signature</dt>
                      <dd>
                        <RecoveredSigner raw={tx.raw} keys={keys} />
                      </dd>
                    </div>
                    <div>
                      <dt>On behalf of</dt>
                      <dd>
                        <AddressText address={tx.from} keys={keys} />
                      </dd>
                    </div>
                    <div>
                      <dt>Nonce</dt>
                      <dd className="num">
                        {tx.nonce}
                        {twins.length > 0 ? (
                          <span className="badge same-nonce">same as #{twins.join(", #")}</span>
                        ) : null}
                      </dd>
                    </div>
                    {tx.hash ? (
                      <div>
                        <dt>Transaction hash</dt>
                        <dd className="address">
                          <code title={tx.hash}>{shortHash(tx.hash)}</code>
                          <CopyButton text={tx.hash} what={`hash of prepared transaction #${number}`} />
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  {tx.predictedRejection ? (
                    <p className="hint">Dry run predicts it will be rejected: {tx.predictedRejection}</p>
                  ) : null}
                  <details>
                    <summary>Signed bytes ({(tx.raw.length - 2) / 2} bytes)</summary>
                    <textarea readOnly value={tx.raw} rows={3} aria-label={`Bytes of prepared transaction #${number}`} />
                    <CopyButton text={tx.raw} what={`bytes of prepared transaction #${number}`} label="Copy bytes" />
                  </details>
                  <div className="row tight">
                    <select
                      value={endpointId}
                      onChange={(e) => setVia((v) => ({ ...v, [item.id]: e.target.value }))}
                      aria-label={`Endpoint for #${number}`}
                    >
                      {endpoints.map((e) => (
                        <option key={e.id} value={e.id} disabled={!e.enabled}>
                          via {e.name}
                          {e.enabled ? "" : " (off)"}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!endpoint?.enabled || sending}
                      onClick={() => onSend(item.id, endpointId)}
                    >
                      {sending ? "Sending…" : item.attempts.length === 0 ? "Send" : "Resend"}
                    </button>
                    {!endpoint?.enabled ? <span className="hint warn-text">{endpoint?.name ?? "This endpoint"} is off.</span> : null}
                  </div>
                  {item.attempts.length > 0 ? (
                    <ol className="attempts">
                      {item.attempts.map((attempt) => (
                        <li key={attempt.id}>
                          <OutcomeBadge outcome={attempt.outcome} />{" "}
                          <span className="num muted">{formatTime(attempt.time)}</span>{" "}
                          {attempt.outcome ? describeOutcome(attempt.outcome) : `Sending via ${attempt.endpoint}…`}
                        </li>
                      ))}
                    </ol>
                  ) : null}
                </li>
              );
            })}
          </ol>
          <div className="row batch">
            <button
              type="button"
              disabled={selected.length < 2 || offSelected}
              onClick={() => {
                for (const item of selected) void onSend(item.id, endpointOf(item.id));
              }}
            >
              {selected.length < 2 ? "Send selected together" : `Send ${selected.length} selected together`}
            </button>
            <span className={`hint ${offSelected || sameEndpoint ? "warn-text" : ""}`} role={offSelected ? "alert" : undefined}>
              {offSelected
                ? "A selected transaction uses an endpoint that is off. Pick another endpoint for it."
                : sameEndpoint
                  ? "All selected go through the same endpoint. For a conflict test, use different ones."
                  : "Tick two or more. Each goes through the endpoint on its row."}
            </span>
          </div>
        </>
      )}
    </Section>
  );
}

function PrepareForm({ registry, endpoints, assets, keys, actor, setItems }: Props) {
  const [kind, setKind] = useState<"transfer" | "redeem">("transfer");
  const [assetId, setAssetId] = useState<Hex | "">("");
  const [recipient, setRecipient] = useState<Role>("Bob");
  const [signer, setSigner] = useState<Signer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const chosenSigner: Signer = signer ?? actor;
  const asset = assets.find((a) => a.id === assetId) ?? assets.at(-1) ?? null;

  const prepare = async () => {
    setError(null);
    if (!asset) return setError("Issue a license first.");
    const to = addressOf(keys, recipient);
    if (kind === "transfer" && !to) return setError(`${recipient} has no address yet. Create keys under Accounts.`);
    const operation: Operation =
      kind === "transfer" && to ? { kind: "transfer", assetId: asset.id, to } : { kind: "redeem", assetId: asset.id };

    setBusy(true);
    try {
      const { value: transaction } = await withFailover(registry, endpoints, (client) => {
        if (chosenSigner === "nobody") return unsignedOperation(client, registry, asset.owner, operation);
        const account = accountOf(keys, chosenSigner);
        if (!account) throw new Error(`${chosenSigner} has no key in this browser.`);
        return signOperation(client, registry, account, operation);
      });
      const title = `${describeOperation(operation, assets, keys)}, ${
        chosenSigner === "nobody" ? "unsigned" : `signed by ${chosenSigner}`
      }`;
      setItems((previous) => [...previous, { id: crypto.randomUUID(), createdAt: Date.now(), title, transaction, attempts: [] }]);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="row form"
      onSubmit={(event) => {
        event.preventDefault();
        void prepare();
      }}
    >
      <label className="field">
        <span>Transaction</span>
        <select value={kind} onChange={(e) => setKind(e.target.value as "transfer" | "redeem")}>
          <option value="transfer">Transfer</option>
          <option value="redeem">Redeem</option>
        </select>
      </label>
      <label className="field">
        <span>License</span>
        <select value={asset?.id ?? ""} onChange={(e) => setAssetId(e.target.value as Hex)} disabled={assets.length === 0}>
          {assets.length === 0 ? <option value="">No licenses yet</option> : null}
          {assets.map((a) => (
            <option key={a.id} value={a.id}>
              {assetName(a)}
            </option>
          ))}
        </select>
      </label>
      {kind === "transfer" ? (
        <label className="field">
          <span>To</span>
          <select value={recipient} onChange={(e) => setRecipient(e.target.value as Role)}>
            {ROLES.map((role) => (
              <option key={role} value={role}>
                {role}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="field">
        <span>Signer</span>
        <select value={chosenSigner} onChange={(e) => setSigner(e.target.value as Signer)}>
          {ROLES.map((role) => (
            <option key={role} value={role}>
              {role}
            </option>
          ))}
          <option value="nobody">Nobody (unsigned)</option>
        </select>
      </label>
      <button type="submit" className="primary" disabled={busy || !asset}>
        {busy ? "Preparing…" : chosenSigner === "nobody" ? "Build unsigned" : "Sign only"}
      </button>
      {error ? (
        <p className="notice error full" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** The signer recovered from the bytes themselves, which is what the chain checks. */
function RecoveredSigner({ raw, keys }: { raw: Hex; keys: KeyStore }) {
  const [signer, setSigner] = useState<{ address: Address | null } | { error: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    recoverSigner(raw).then(
      (address) => !cancelled && setSigner({ address }),
      (error) => !cancelled && setSigner({ error: describeError(error) }),
    );
    return () => {
      cancelled = true;
    };
  }, [raw]);
  if (!signer) return <span className="muted">checking…</span>;
  if ("error" in signer) return <span className="bad">invalid signature: {signer.error}</span>;
  if (!signer.address) return <span className="warn-text">none (unsigned)</span>;
  return (
    <span>
      recovered <AddressText address={signer.address} keys={keys} copy />
    </span>
  );
}
