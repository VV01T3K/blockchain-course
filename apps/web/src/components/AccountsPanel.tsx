import { useRef, useState } from "react";
import { type Address, type Hex, parseEther } from "viem";
import type { Registry } from "../lib/chain.ts";
import { explorerLink, formatEth } from "../lib/format.ts";
import {
  KEYS_STORAGE_KEY,
  type KeyStore,
  LOCAL_ISSUER_KEY,
  ROLES,
  type Role,
  accountFromKey,
  newPrivateKey,
  parsePrivateKey,
  shortAddress,
} from "../lib/identities.ts";
import {
  FilePasswordNeeded,
  type StoredKey,
  type Vault,
  isProtected,
  protectKey,
  readVaultFile,
  vaultFile,
} from "../lib/vault.ts";
import { CopyButton, ExternalLink, Secret, Section } from "./common.tsx";

type Props = {
  vault: Vault;
  setVault: (next: Vault | ((previous: Vault) => Vault)) => void;
  unlocked: KeyStore;
  onUnlock: (role: Role) => void;
  onRemember: (role: Role, key: Hex) => void;
  onLock: (role: Role) => void;
  balances: Partial<Record<Role, bigint>>;
  issuer: Address | null;
  isLocal: boolean;
  registry: Registry;
  fundAmount: string;
  // Below this an account cannot pay its fees.
  lowBalance: bigint;
  users: Role[];
  onFund: (role: Role, value: bigint) => Promise<void>;
};

// What the key form for one account is doing.
type KeyForm = { role: Role; mode: "create" | "import" | "protect" };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function AccountsPanel(props: Props) {
  const { vault, setVault, unlocked, balances, issuer, isLocal, registry, fundAmount, lowBalance, users, onFund } = props;
  const isLow = (balance: bigint | undefined) => balance !== undefined && balance < lowBalance;
  const [form, setForm] = useState<KeyForm | null>(null);
  const [inspecting, setInspecting] = useState<Role | null>(null);
  const [funding, setFunding] = useState(false);
  const [open, setOpen] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);

  const issuerAddress = vault.Issuer?.address ?? null;
  const wrongIssuer = issuer && issuerAddress && issuerAddress !== issuer;
  const unfunded = users.filter((role) => vault[role] && isLow(balances[role]));
  const unprotected = ROLES.filter((role) => vault[role] && !isProtected(vault[role]) && !isPublicTestKey(vault[role]));
  const ready = ROLES.every((role) => vault[role]) && unfunded.length === 0 && !wrongIssuer && unprotected.length === 0;
  const funded = users.filter((r) => vault[r]);

  const fundAll = async () => {
    setFunding(true);
    try {
      // One at a time: they share the Issuer's nonce.
      for (const role of funded) await onFund(role, parseEther(fundAmount));
    } finally {
      setFunding(false);
    }
  };

  const store = (role: Role, stored: StoredKey, key: Hex) => {
    setVault((previous) => ({ ...previous, [role]: stored }));
    props.onRemember(role, key);
    setForm(null);
  };

  const saveFile = () => {
    try {
      const text = vaultFile(vault);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      link.download = "license-registry-keys.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 0);
    } catch (e) {
      alert(message(e));
    }
  };

  const loadFile = async (file: File) => {
    setLoading(true);
    try {
      const text = await file.text();
      let loaded: Vault;
      try {
        loaded = await readVaultFile(text);
      } catch (e) {
        if (!(e instanceof FilePasswordNeeded)) throw e;
        const password = prompt(e.message);
        if (!password) return;
        loaded = await readVaultFile(text, password);
      }
      const replaced = ROLES.filter((role) => loaded[role] && vault[role] && vault[role].address !== loaded[role].address);
      if (
        replaced.length > 0 &&
        !confirm(
          `Replace the keys of ${replaced.join(", ")}? The current keys exist only in this browser; without them, their licenses and ETH cannot be used.`,
        )
      )
        return;
      setVault((previous) => ({ ...previous, ...loaded }));
      for (const role of ROLES) if (loaded[role]) props.onLock(role);
    } catch (e) {
      alert(message(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Section
      title="Accounts"
      hint={
        <>
          Each key is stored in this browser (localStorage <code>{KEYS_STORAGE_KEY}</code>), encrypted with its own user's
          password. Only signed bytes leave the browser.
        </>
      }
      collapsible={{
        open: open ?? !ready,
        onToggle: setOpen,
        summary: ready ? "All four accounts have protected keys and ETH." : undefined,
      }}
      actions={
        <>
          {issuerAddress && funded.length > 0 ? (
            <button type="button" disabled={funding} onClick={fundAll}>
              {funding ? "Funding…" : `Fund ${funded.join(", ").replace(/, ([^,]*)$/, " & $1")}`}
            </button>
          ) : null}
          {ROLES.some((role) => vault[role]) ? (
            <button type="button" onClick={saveFile}>
              Save keys to file
            </button>
          ) : null}
          <button type="button" disabled={loading} onClick={() => filePicker.current?.click()}>
            {loading ? "Loading…" : "Load keys from file"}
          </button>
          <input
            ref={filePicker}
            type="file"
            accept="application/json,.json"
            hidden
            aria-label="Key file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void loadFile(file);
            }}
          />
        </>
      }
    >
      {!vault.Issuer ? (
        <div className="notice">
          <p>
            The Issuer key is not in this browser. Import <code>DEPLOYER_PRIVATE_KEY</code> from <code>.env</code>.
          </p>
          {isLocal ? (
            <button
              type="button"
              onClick={() => setVault((previous) => ({ ...previous, Issuer: { address: accountFromKey(LOCAL_ISSUER_KEY).address, plain: LOCAL_ISSUER_KEY } }))}
            >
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
      {unprotected.length > 0 ? (
        <p className="notice error" role="alert">
          No password yet for {unprotected.join(", ")}: anyone using this browser can read{" "}
          {unprotected.length === 1 ? "that key" : "those keys"}. Use Set password below.
        </p>
      ) : null}

      <ul className="accounts">
        {ROLES.map((role) => {
          const stored = vault[role];
          const address = stored?.address ?? null;
          const balance = balances[role];
          const locked = stored && isProtected(stored) && !unlocked[role];
          return (
            <li key={role}>
              <div className="row between">
                <strong>{role}</strong>
                <span className={`num ${address && isLow(balance) ? "warn-text" : ""}`}>
                  {address ? (isLow(balance) ? `${formatEth(balance ?? 0n)}, needs funding` : formatEth(balance)) : "no key"}
                </span>
              </div>
              {address ? (
                <div className="row tight">
                  <ExternalLink href={explorerLink(registry, "address", address)}>
                    <code title={address}>{shortAddress(address)}</code>
                  </ExternalLink>
                  <CopyButton text={address} what={`address of ${role}`} />
                  <span className={stored && !isProtected(stored) && !isPublicTestKey(stored) ? "bad" : "muted"}>
                    {!stored || !isProtected(stored)
                      ? isPublicTestKey(stored)
                        ? "public local test key"
                        : "no password"
                      : locked
                        ? "locked"
                        : "unlocked in this tab"}
                  </span>
                </div>
              ) : null}
              <div className="row tight">
                {address && role !== "Issuer" ? (
                  <button type="button" disabled={!issuerAddress} onClick={() => onFund(role, parseEther(fundAmount))}>
                    Send {fundAmount} ETH
                  </button>
                ) : null}
                {stored && isProtected(stored) ? (
                  locked ? (
                    <button type="button" onClick={() => props.onUnlock(role)}>
                      Unlock
                    </button>
                  ) : (
                    <button type="button" onClick={() => props.onLock(role)}>
                      Lock
                    </button>
                  )
                ) : null}
                {stored && !isProtected(stored) && !isPublicTestKey(stored) ? (
                  <button type="button" className="primary" onClick={() => setForm({ role, mode: "protect" })}>
                    Set password
                  </button>
                ) : null}
                {stored ? (
                  <button
                    type="button"
                    className="link"
                    aria-expanded={inspecting === role}
                    onClick={() => setInspecting(inspecting === role ? null : role)}
                  >
                    {inspecting === role ? "Hide key" : "Inspect key"}
                  </button>
                ) : null}
                {!stored && role !== "Issuer" ? (
                  <button type="button" className="primary" onClick={() => setForm({ role, mode: "create" })}>
                    Create key
                  </button>
                ) : null}
                {form?.role === role ? null : (
                  <button type="button" className="link" onClick={() => setForm({ role, mode: "import" })}>
                    {stored ? "Replace key" : "Import key"}
                  </button>
                )}
              </div>
              {inspecting === role && stored ? <KeyInspection role={role} stored={stored} unlocked={unlocked[role]} /> : null}
              {form?.role === role ? (
                <KeyFormView
                  role={role}
                  mode={form.mode}
                  stored={stored}
                  onStore={(next, key) => store(role, next, key)}
                  onCancel={() => setForm(null)}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function isPublicTestKey(stored: StoredKey | undefined): boolean {
  return Boolean(stored && !isProtected(stored) && stored.plain === LOCAL_ISSUER_KEY);
}

function KeyInspection({ role, stored, unlocked }: { role: Role; stored: StoredKey; unlocked: Hex | undefined }) {
  return (
    <div className="notice">
      <p className="hint">
        Stored in <code>localStorage[&quot;{KEYS_STORAGE_KEY}&quot;]</code> ({role}) in this browser only. There is no server
        and no database.
      </p>
      {isProtected(stored) ? (
        <>
          <p className="hint">
            Encrypted with {role}'s own password: PBKDF2-SHA256 ({stored.kdf.iterations.toLocaleString("en")} rounds) and
            AES-256-GCM. Without that password nobody, including whoever runs the Issuer, can read or use this key. What is
            stored:
          </p>
          <code className="wrap">{stored.ciphertext}</code>
          {unlocked ? (
            <>
              <p className="hint">Decrypted in this tab's memory until reload or Lock:</p>
              <Secret value={unlocked} what={`private key of ${role}`} />
            </>
          ) : (
            <p className="hint">Locked: the plain key is not in this tab.</p>
          )}
        </>
      ) : (
        <>
          <p className="hint">Stored without a password:</p>
          <Secret value={stored.plain} what={`private key of ${role}`} />
        </>
      )}
    </div>
  );
}

function KeyFormView(props: {
  role: Role;
  mode: KeyForm["mode"];
  stored: StoredKey | undefined;
  onStore: (stored: StoredKey, key: Hex) => void;
  onCancel: () => void;
}) {
  const { role, mode, stored } = props;
  const [key, setKey] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError(null);
    try {
      const plain =
        mode === "create" ? newPrivateKey() : mode === "protect" && stored && !isProtected(stored) ? stored.plain : parsePrivateKey(key);
      if (password.length === 0) throw new Error(`Choose a password for ${role}.`);
      if (password !== repeat) throw new Error("The two passwords differ.");
      if (mode === "import" && stored && stored.address !== accountFromKey(plain).address) {
        const replace = confirm(
          `Replace ${role}'s key? The current key exists only in this browser; without it, ${role}'s licenses and ETH cannot be used.`,
        );
        if (!replace) return;
      }
      setBusy(true);
      props.onStore(await protectKey(plain, password), plain);
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  };

  return (
    <form
      className="notice"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="hint">
        {mode === "create"
          ? `${role} chooses a password. A new key is made in this browser and stored encrypted with it.`
          : mode === "protect"
            ? `${role} chooses a password. The key is encrypted with it and the unprotected copy is replaced.`
            : `Paste ${role}'s private key and choose ${role}'s password.`}{" "}
        The password cannot be recovered.
      </p>
      <div className="row tight">
        {mode === "import" ? (
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="0x… (64 hex characters)"
            autoComplete="off"
            aria-label={`Private key for ${role}`}
          />
        ) : null}
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={`${role}'s password`}
          autoComplete="new-password"
          aria-label={`New password of ${role}`}
        />
        <input
          type="password"
          value={repeat}
          onChange={(e) => setRepeat(e.target.value)}
          placeholder="Repeat password"
          autoComplete="new-password"
          aria-label={`Repeat password of ${role}`}
        />
        <button type="submit" disabled={busy}>
          {busy ? "Encrypting…" : "Save"}
        </button>
        <button type="button" className="link" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
      {error ? (
        <p className="bad" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
