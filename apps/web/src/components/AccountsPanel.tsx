import { useState } from "react";
import { type Address, parseEther } from "viem";
import type { Registry } from "../lib/chain.ts";
import { explorerLink, formatEth } from "../lib/format.ts";
import {
  KEYS_STORAGE_KEY,
  type KeyStore,
  LOCAL_ISSUER_KEY,
  ROLES,
  type Role,
  addressOf,
  parsePrivateKey,
  shortAddress,
  withNewKeys,
} from "../lib/identities.ts";
import { CopyButton, ExternalLink, Secret, Section } from "./common.tsx";

type Props = {
  keys: KeyStore;
  setKeys: (next: KeyStore | ((previous: KeyStore) => KeyStore)) => void;
  balances: Partial<Record<Role, bigint>>;
  /** The issuer recorded in the contract. */
  issuer: Address | null;
  isLocal: boolean;
  registry: Registry;
  fundAmount: string;
  users: Role[];
  onFund: (role: Role, value: bigint) => Promise<void>;
};

export function AccountsPanel({ keys, setKeys, balances, issuer, isLocal, registry, fundAmount, users, onFund }: Props) {
  const [importing, setImporting] = useState<Role | null>(null);
  const [inspecting, setInspecting] = useState<Role | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [funding, setFunding] = useState(false);
  const [open, setOpen] = useState<boolean | null>(null);

  const missingUsers = users.filter((role) => !keys[role]);
  const issuerAddress = addressOf(keys, "Issuer");
  const wrongIssuer = issuer && issuerAddress && issuerAddress !== issuer;
  const unfunded = users.filter((role) => keys[role] && balances[role] === 0n);
  const ready = ROLES.every((role) => keys[role]) && unfunded.length === 0 && !wrongIssuer;

  const fundAll = async () => {
    setFunding(true);
    try {
      // One after another: they all come from the Issuer's account.
      for (const role of users) if (keys[role]) await onFund(role, parseEther(fundAmount));
    } finally {
      setFunding(false);
    }
  };

  const startImport = (role: Role) => {
    setImporting(role);
    setText("");
    setError(null);
  };

  const submitImport = (role: Role) => {
    try {
      const key = parsePrivateKey(text);
      if (keys[role] && keys[role] !== key) {
        const replace = confirm(
          `Replace ${role}'s key? The current key exists only in this browser; without it, ${role}'s licenses and ETH cannot be used.`,
        );
        if (!replace) return;
      }
      setKeys((previous) => ({ ...previous, [role]: key }));
      setImporting(null);
      setText("");
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Section
      title="Accounts"
      hint={
        <>
          Keys stay in this browser, in localStorage under <code>{KEYS_STORAGE_KEY}</code>. Only signed bytes leave it.
        </>
      }
      collapsible={{
        open: open ?? !ready,
        onToggle: setOpen,
        summary: ready ? "All four accounts have keys and ETH." : undefined,
      }}
      actions={
        <>
          {missingUsers.length > 0 ? (
            <button type="button" className="primary" onClick={() => setKeys((previous) => withNewKeys(previous, users))}>
              Create keys for {missingUsers.join(", ")}
            </button>
          ) : null}
          {issuerAddress && missingUsers.length < users.length ? (
            <button type="button" disabled={funding} onClick={fundAll}>
              {funding ? "Funding…" : `Fund ${users.filter((r) => keys[r]).join(", ").replace(/, ([^,]*)$/, " & $1")}`}
            </button>
          ) : null}
        </>
      }
    >
      {!keys.Issuer ? (
        <div className="notice">
          <p>
            The Issuer key is not in this browser. Import <code>DEPLOYER_PRIVATE_KEY</code> from <code>.env</code>.
          </p>
          {isLocal ? (
            <button type="button" onClick={() => setKeys((previous) => ({ ...previous, Issuer: LOCAL_ISSUER_KEY }))}>
              Use the local test Issuer
            </button>
          ) : null}
        </div>
      ) : null}
      {wrongIssuer ? (
        <p className="notice error" role="alert">
          This key is not the contract's Issuer ({shortAddress(issuer)}). Issuing will be rejected.
        </p>
      ) : null}

      <ul className="accounts">
        {ROLES.map((role) => {
          const address = addressOf(keys, role);
          const key = keys[role];
          const balance = balances[role];
          return (
            <li key={role}>
              <div className="row between">
                <strong>{role}</strong>
                <span className={`num ${address && balance === 0n ? "warn-text" : ""}`}>
                  {address ? (balance === 0n ? "0 ETH, needs funding" : formatEth(balance)) : "no key"}
                </span>
              </div>
              {address ? (
                <div className="row tight">
                  <ExternalLink href={explorerLink(registry, "address", address)}>
                    <code title={address}>{shortAddress(address)}</code>
                  </ExternalLink>
                  <CopyButton text={address} what={`address of ${role}`} />
                </div>
              ) : null}
              <div className="row tight">
                {address && role !== "Issuer" ? (
                  <button type="button" disabled={!issuerAddress} onClick={() => onFund(role, parseEther(fundAmount))}>
                    Send {fundAmount} ETH
                  </button>
                ) : null}
                {key ? (
                  <button
                    type="button"
                    className="link"
                    aria-expanded={inspecting === role}
                    onClick={() => setInspecting(inspecting === role ? null : role)}
                  >
                    {inspecting === role ? "Hide key" : "Inspect key"}
                  </button>
                ) : null}
                {importing === role ? null : (
                  <button type="button" className="link" onClick={() => startImport(role)}>
                    {address ? "Replace key" : "Import key"}
                  </button>
                )}
              </div>
              {inspecting === role && key ? (
                <div className="notice">
                  <p className="hint">
                    Stored in <code>localStorage[&quot;{KEYS_STORAGE_KEY}&quot;]</code> ({role})
                  </p>
                  <Secret value={key} what={`private key of ${role}`} />
                </div>
              ) : null}
              {importing === role ? (
                <form
                  className="row tight"
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitImport(role);
                  }}
                >
                  <input
                    type="password"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    placeholder="0x… (64 hex characters)"
                    autoComplete="off"
                    aria-label={`Private key for ${role}`}
                    aria-invalid={error ? true : undefined}
                  />
                  <button type="submit">Save key</button>
                  <button type="button" className="link" onClick={() => setImporting(null)}>
                    Cancel
                  </button>
                  {error ? (
                    <p className="bad full" role="alert">
                      {error}
                    </p>
                  ) : null}
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
