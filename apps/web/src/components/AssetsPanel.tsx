import { useId, useState } from "react";
import type { Address, Hex } from "viem";
import { type Asset, type Operation, assetIdToUuid, newAssetId } from "../lib/chain.ts";
import { assetName, describeOutcome, nextLabel, shortUuid } from "../lib/format.ts";
import { type KeyStore, ROLES, type Role, addressOf } from "../lib/identities.ts";
import type { LogEntry } from "../lib/records.ts";
import { AddressText, CopyButton, OutcomeBadge, Section, StatusBadge } from "./common.tsx";

export type Lookup =
  | { kind: "found"; owner: Address; asset: Asset; endpoint: string }
  | { kind: "missing"; assetId: Hex }
  | { kind: "invalid" }
  | { kind: "error"; message: string };

type Props = {
  assets: Asset[] | null;
  keys: KeyStore;
  actor: Role;
  selected: Hex | null;
  /** Licenses with a transaction in flight from this browser. */
  busy: ReadonlySet<Hex>;
  log: LogEntry[];
  onSelect: (id: Hex | null) => void;
  onRun: (role: Role, operation: Operation) => Promise<void>;
  onLookup: (uuid: string) => Promise<Lookup>;
};

export function AssetsPanel(props: Props) {
  const { assets, actor } = props;
  // The newest result of each license, from the log (newest first).
  const latest = new Map<Hex, LogEntry>();
  for (const entry of props.log) if (entry.assetId && !latest.has(entry.assetId)) latest.set(entry.assetId, entry);

  return (
    <Section title="Licenses" hint={<>Transfer and Redeem are signed by <strong>{actor}</strong>; the contract decides.</>}>
      <IssueForm {...props} assets={assets ?? []} />
      <LookupForm {...props} />
      {assets === null ? (
        <p className="empty" role="status">
          Reading licenses from the contract…
        </p>
      ) : assets.length === 0 ? (
        <p className="empty">No licenses yet. Issue the first one above.</p>
      ) : (
        <div className="scroll">
        <table className="licenses stack">
          <thead>
            <tr>
              <th scope="col">License</th>
              <th scope="col">UUID</th>
              <th scope="col">Owner</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Actions as {actor}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {assets.map((asset) => (
              <AssetRow
                key={asset.id}
                {...props}
                asset={asset}
                isSelected={props.selected === asset.id}
                isBusy={props.busy.has(asset.id)}
                last={latest.get(asset.id) ?? null}
              />
            ))}
          </tbody>
        </table>
        </div>
      )}
    </Section>
  );
}

function IssueForm({ assets, keys, onRun }: Props & { assets: Asset[] }) {
  const [label, setLabel] = useState("");
  const [recipient, setRecipient] = useState<Role>("Alice");
  const id = useId();
  const suggested = nextLabel(assets);
  const to = addressOf(keys, recipient);
  const hasIssuer = Boolean(keys.Issuer);
  const problem = !hasIssuer
    ? "Add the Issuer key under Accounts to issue licenses."
    : !to
      ? `${recipient} has no address yet. Create keys under Accounts.`
      : null;

  return (
    <form
      className="row form"
      aria-describedby={problem ? `${id}-problem` : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (problem || !to) return;
        const chosen = label.trim() || suggested;
        setLabel("");
        void onRun("Issuer", { kind: "issue", assetId: newAssetId(), to, label: chosen });
      }}
    >
      <label className="field">
        <span>Label</span>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={suggested} maxLength={64} size={8} />
      </label>
      <label className="field">
        <span>Owner</span>
        <select value={recipient} onChange={(e) => setRecipient(e.target.value as Role)}>
          {ROLES.map((role) => (
            <option key={role} value={role}>
              {role}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="primary" disabled={Boolean(problem)}>
        Issue as Issuer
      </button>
      {problem ? (
        <p className="hint warn-text" id={`${id}-problem`}>
          {problem}
        </p>
      ) : null}
    </form>
  );
}

function LookupForm({ keys, onLookup }: Props) {
  const [uuid, setUuid] = useState("");
  const [result, setResult] = useState<Lookup | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="row form lookup"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setResult(await onLookup(uuid));
        setBusy(false);
      }}
    >
      <label className="field grow">
        <span>Look up by UUID</span>
        <input
          value={uuid}
          onChange={(e) => setUuid(e.target.value)}
          placeholder="3f2504e0-4f89-41d3-9a0c-0305e82c3301"
          spellCheck={false}
          autoComplete="off"
        />
      </label>
      <button type="submit" disabled={busy || uuid.trim() === ""}>
        {busy ? "Reading…" : "Look up"}
      </button>
      {result ? (
        <p className="lookup-result" role="status">
          {result.kind === "found" ? (
            <>
              <strong>{assetName(result.asset)}</strong> owned by{" "}
              <AddressText address={result.owner} keys={keys} copy />{" "}
              <StatusBadge status={result.asset.status} /> <span className="muted">via {result.endpoint}</span>
            </>
          ) : result.kind === "missing" ? (
            <>No license has this UUID.</>
          ) : result.kind === "invalid" ? (
            <span className="bad">This is not a UUID. It looks like 3f2504e0-4f89-41d3-9a0c-0305e82c3301.</span>
          ) : (
            <span className="bad">Could not read the contract: {result.message}</span>
          )}
        </p>
      ) : null}
    </form>
  );
}

function AssetRow(
  props: Props & { asset: Asset; isSelected: boolean; isBusy: boolean; last: LogEntry | null },
) {
  const { asset, keys, actor, last } = props;
  const [recipient, setRecipient] = useState<Role | null>(null);
  // Until one is chosen, suggest a user other than whoever is signing. An
  // explicit choice is kept as is, including transferring to oneself.
  const target = recipient ?? ROLES.find((role) => role !== actor && role !== "Issuer") ?? "Alice";
  const to = addressOf(keys, target);
  const uuid = assetIdToUuid(asset.id);
  const name = assetName(asset);

  return (
    <tr className={props.isSelected ? "selected" : ""}>
      <th scope="row" data-label="License">
        {name}
      </th>
      <td data-label="UUID">
        <span className="address">
          <code title={uuid}>{shortUuid(asset.id)}</code>
          <CopyButton text={uuid} what={`UUID of ${name}`} />
        </span>
      </td>
      <td data-label="Owner">
        <AddressText address={asset.owner} keys={keys} compact />
      </td>
      <td data-label="Status">
        <span className="row tight nowrap">
          <StatusBadge status={asset.status} />
          {props.isBusy ? (
            <OutcomeBadge outcome={null} />
          ) : last ? (
            <span title={last.outcome ? describeOutcome(last.outcome) : undefined}>
              <OutcomeBadge outcome={last.outcome} />
            </span>
          ) : null}
        </span>
      </td>
      <td className="actions">
        <div className="row tight nowrap">
          <select
            value={target}
            onChange={(e) => setRecipient(e.target.value as Role)}
            aria-label={`Recipient of ${name}`}
            disabled={props.isBusy}
          >
            {ROLES.map((role) => (
              <option key={role} value={role}>
                to {role}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!to || props.isBusy}
            aria-label={`Transfer ${name} to ${target}`}
            onClick={() => to && props.onRun(actor, { kind: "transfer", assetId: asset.id, to })}
          >
            Transfer
          </button>
          <button
            type="button"
            disabled={props.isBusy}
            aria-label={`Redeem ${name}`}
            onClick={() => props.onRun(actor, { kind: "redeem", assetId: asset.id })}
          >
            Redeem
          </button>
          <button
            type="button"
            className="link"
            aria-expanded={props.isSelected}
            aria-label={`Details of ${name}`}
            onClick={() => props.onSelect(props.isSelected ? null : asset.id)}
          >
            Details
          </button>
        </div>
      </td>
    </tr>
  );
}
