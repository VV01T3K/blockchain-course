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
  withNewKeys,
} from "../lib/identities.ts";
import { CopyButton, ExternalLink, Section } from "./common.tsx";

type Props = {
  keys: KeyStore;
  setKeys: (next: KeyStore | ((previous: KeyStore) => KeyStore)) => void;
  balances: Partial<Record<Role, bigint>>;
  /** The issuer recorded in the contract. */
  issuer: Address | null;
  isLocal: boolean;
  registry: Registry;
  onFund: (role: Role, value: bigint, label: string) => Promise<void>;
};

const USERS = ROLES.filter((role) => role !== "Issuer");

export function AccountsPanel({ keys, setKeys, balances, issuer, isLocal, registry, onFund }: Props) {
  const [importing, setImporting] = useState<Role | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Role | null>(null);

  const fundAmount = isLocal ? "1" : "0.003";
  const missingUsers = USERS.filter((role) => !keys[role]);
  const issuerAddress = addressOf(keys, "Issuer");
  const wrongIssuer = issuer && issuerAddress && issuerAddress !== issuer;

  const submitImport = (role: Role) => {
    try {
      const key = parsePrivateKey(text);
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
          Private keys are created and kept in this browser only, under local storage key{" "}
          <code>{KEYS_STORAGE_KEY}</code>. They are never sent anywhere; only signed operations are.
        </>
      }
      actions={
        missingUsers.length > 0 ? (
          <button
            type="button"
            className="primary"
            onClick={() => setKeys((previous) => withNewKeys(previous, USERS))}
          >
            Create keys for {missingUsers.join(", ")}
          </button>
        ) : null
      }
    >
      {!keys.Issuer ? (
        <p className="notice">
          The Issuer's key is not in this browser yet. Import the <code>DEPLOYER_PRIVATE_KEY</code> value
          from <code>.env</code>.{" "}
          {isLocal ? (
            <button type="button" onClick={() => setKeys((previous) => ({ ...previous, Issuer: LOCAL_ISSUER_KEY }))}>
              Use the local test issuer
            </button>
          ) : null}
        </p>
      ) : null}
      {wrongIssuer ? (
        <p className="notice error">
          This Issuer key is not the contract's issuer ({issuer}). Issuing will be rejected.
        </p>
      ) : null}

      <ul className="accounts">
        {ROLES.map((role) => {
          const address = addressOf(keys, role);
          return (
            <li key={role}>
              <div className="row between">
                <strong>{role}</strong>
                <span>{address ? formatEth(balances[role]) : "no key"}</span>
              </div>
              {address ? (
                <div className="row tight">
                  <ExternalLink href={explorerLink(registry, "address", address)}>
                    <code>{address}</code>
                  </ExternalLink>
                  <CopyButton text={address} />
                </div>
              ) : null}
              <div className="row tight">
                {address && role !== "Issuer" ? (
                  <button
                    type="button"
                    disabled={!issuerAddress}
                    onClick={() => onFund(role, parseEther(fundAmount), `${fundAmount} ETH`)}
                  >
                    Send {fundAmount} ETH for fees
                  </button>
                ) : null}
                {address ? (
                  <button type="button" className="link" onClick={() => setRevealed(revealed === role ? null : role)}>
                    {revealed === role ? "Hide key" : "Show key"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setImporting(importing === role ? null : role);
                    setText("");
                    setError(null);
                  }}
                >
                  {address ? "Replace key" : "Import key"}
                </button>
              </div>
              {revealed === role && keys[role] ? (
                <p className="key">
                  <code>{keys[role]}</code> <CopyButton text={keys[role]} />
                </p>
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
                    placeholder="0x… private key"
                    autoComplete="off"
                    aria-label={`Private key for ${role}`}
                  />
                  <button type="submit">Save</button>
                  {error ? <span className="bad">{error}</span> : null}
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
