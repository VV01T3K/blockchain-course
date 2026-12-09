import { useEffect, useId, useRef, useState } from "react";
import type { Hex } from "viem";
import type { Role } from "../lib/identities.ts";
import { type StoredKey, unlockKey } from "../lib/vault.ts";

// Asks a user for their password before their key can sign.
export function UnlockDialog({ role, stored, onDone }: { role: Role; stored: StoredKey; onDone: (key: Hex | null) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      onDone(await unlockKey(stored, password));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="card unlock" aria-labelledby={`${id}-title`} onCancel={() => onDone(null)}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <h2 id={`${id}-title`}>{role}'s password</h2>
        <p className="hint">
          {role}'s key is stored encrypted with {role}'s own password. It is decrypted in this tab's memory only, until the
          page is reloaded or the key is locked.
        </p>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password"
          autoComplete="current-password"
          aria-label={`Password of ${role}`}
          aria-invalid={error ? true : undefined}
          autoFocus
        />
        {error ? (
          <p className="bad" role="alert">
            {error}
          </p>
        ) : null}
        <div className="row tight">
          <button type="submit" className="primary" disabled={busy || password.length === 0}>
            {busy ? "Unlocking…" : `Unlock ${role}`}
          </button>
          <button type="button" className="link" onClick={() => onDone(null)}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
