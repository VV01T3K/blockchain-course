import { useState } from "react";
import type { Hex } from "viem";
import { type Asset, type Operation, assetIdToUuid, newAssetId } from "../lib/chain.ts";
import { assetName } from "../lib/format.ts";
import { type KeyStore, ROLES, type Role, addressOf, displayAddress } from "../lib/identities.ts";
import { CopyButton, Section, StatusBadge } from "./common.tsx";

type Props = {
  assets: Asset[] | null;
  keys: KeyStore;
  actor: Role;
  selected: Hex | null;
  onSelect: (id: Hex | null) => void;
  onRun: (role: Role, operation: Operation) => Promise<void>;
};

export function AssetsPanel({ assets, keys, actor, selected, onSelect, onRun }: Props) {
  return (
    <Section
      title="Licenses"
      hint={
        <>
          Software licenses issued by the vendor (the Issuer). Transfer passes a license to someone else;
          Redeem activates it on a device, after which it can no longer be passed on. Read from the
          contract; Transfer and Redeem are signed by <strong>{actor}</strong>, whoever the owner is, and
          the chain decides whether to accept them.
        </>
      }
    >
      <IssueForm assets={assets ?? []} keys={keys} onRun={onRun} />
      {assets === null ? (
        <p className="hint">Loading…</p>
      ) : assets.length === 0 ? (
        <p className="hint">No licenses yet. The registry is empty.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>License</th>
                <th>Identifier (UUID)</th>
                <th>Owner</th>
                <th>Status</th>
                <th>As {actor}</th>
              </tr>
            </thead>
            <tbody>
              {assets.map((asset) => (
                <AssetRow
                  key={asset.id}
                  asset={asset}
                  keys={keys}
                  actor={actor}
                  isSelected={selected === asset.id}
                  onSelect={onSelect}
                  onRun={onRun}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function IssueForm({ assets, keys, onRun }: Pick<Props, "keys" | "onRun"> & { assets: Asset[] }) {
  const [label, setLabel] = useState("");
  const [recipient, setRecipient] = useState<Role>("Alice");
  const suggested = `L${assets.length + 1}`;
  const to = addressOf(keys, recipient);

  return (
    <form
      className="row form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!to) return;
        const chosen = label.trim() || suggested;
        setLabel("");
        void onRun("Issuer", { kind: "issue", assetId: newAssetId(), to, label: chosen });
      }}
    >
      <label>
        New license
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder={suggested}
          maxLength={64}
          aria-label="License label"
        />
      </label>
      <label>
        for
        <select value={recipient} onChange={(e) => setRecipient(e.target.value as Role)}>
          {ROLES.map((role) => (
            <option key={role} value={role}>
              {role}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="primary" disabled={!to}>
        Issue
      </button>
      <span className="hint">
        {to ? "Signed by the Issuer (the vendor). A new UUID is generated." : `${recipient} has no key yet; create one under Accounts.`}
      </span>
    </form>
  );
}

function AssetRow(props: {
  asset: Asset;
  keys: KeyStore;
  actor: Role;
  isSelected: boolean;
  onSelect: (id: Hex | null) => void;
  onRun: Props["onRun"];
}) {
  const { asset, keys, actor } = props;
  const [recipient, setRecipient] = useState<Role | null>(null);
  // Until one is chosen, suggest a user other than whoever is acting. An
  // explicit choice is kept as is, including transferring to oneself.
  const target = recipient ?? ROLES.find((role) => role !== actor && role !== "Issuer") ?? "Alice";
  const to = addressOf(keys, target);
  const uuid = assetIdToUuid(asset.id);

  return (
    <tr className={props.isSelected ? "selected" : ""}>
      <td>
        <strong>{assetName(asset)}</strong>
      </td>
      <td>
        <code>{uuid}</code> <CopyButton text={uuid} />
      </td>
      <td>{displayAddress(keys, asset.owner)}</td>
      <td>
        <StatusBadge status={asset.status} />
      </td>
      <td>
        <div className="row tight">
          <select
            value={target}
            onChange={(e) => setRecipient(e.target.value as Role)}
            aria-label={`Recipient for ${assetName(asset)}`}
          >
            {ROLES.map((role) => (
              <option key={role} value={role}>
                to {role}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!to}
            onClick={() => to && props.onRun(actor, { kind: "transfer", assetId: asset.id, to })}
          >
            Transfer
          </button>
          <button type="button" title="Activate the license; it can no longer be transferred" onClick={() => props.onRun(actor, { kind: "redeem", assetId: asset.id })}>
            Redeem
          </button>
          <button
            type="button"
            className="link"
            onClick={() => props.onSelect(props.isSelected ? null : asset.id)}
          >
            {props.isSelected ? "Hide details" : "Details"}
          </button>
        </div>
      </td>
    </tr>
  );
}
