import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { Address } from "viem";
import type { Outcome } from "../lib/chain.ts";
import { type KeyStore, roleOf, shortAddress } from "../lib/identities.ts";

export function Section(props: {
  title: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  /** When set, the body can be folded away. */
  collapsible?: { open: boolean; onToggle: (open: boolean) => void; summary?: ReactNode };
  className?: string;
}) {
  const bodyId = useId();
  const open = props.collapsible ? props.collapsible.open : true;
  return (
    <section className={`card ${props.className ?? ""}`}>
      <header className="card-head">
        <div className="card-title">
          {props.collapsible ? (
            <h2>
              <button
                type="button"
                className="fold"
                aria-expanded={open}
                aria-controls={bodyId}
                onClick={() => props.collapsible?.onToggle(!open)}
              >
                <Chevron open={open} />
                {props.title}
              </button>
            </h2>
          ) : (
            <h2>{props.title}</h2>
          )}
          {!open && props.collapsible?.summary ? <p className="hint">{props.collapsible.summary}</p> : null}
          {open && props.hint ? <p className="hint">{props.hint}</p> : null}
        </div>
        {open && props.actions ? <div className="row tight">{props.actions}</div> : null}
      </header>
      <div id={bodyId} hidden={!open}>
        {open ? props.children : null}
      </div>
    </section>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg className={`chevron ${open ? "open" : ""}`} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function OutcomeBadge({ outcome }: { outcome: Outcome | null }) {
  if (!outcome) return <span className="badge pending">PENDING</span>;
  return <span className={`badge ${outcome.outcome.toLowerCase()}`}>{outcome.outcome}</span>;
}

export function StatusBadge({ status }: { status: "ACTIVE" | "REDEEMED" }) {
  return <span className={`badge status-${status.toLowerCase()}`}>{status}</span>;
}

/** Copies `text`. `what` names the thing copied, for screen readers: "Copy UUID of A1". */
export function CopyButton({ text, what, label = "Copy" }: { text: string; what: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), 1500);
  };

  return (
    <button type="button" className="link copy" onClick={copy} aria-label={`Copy ${what}`}>
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label}</span>
    </button>
  );
}

export function ExternalLink({ href, children }: { href: string | null; children: ReactNode }) {
  if (!href) return <>{children}</>;
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** A short address with its role name when known, and a button to copy the full address. */
export function AddressText(props: {
  address: Address | null;
  keys: KeyStore;
  copy?: boolean;
  /** Show only the role name when it is known; the address stays in the tooltip. */
  compact?: boolean;
}) {
  const { address } = props;
  if (!address) return <span className="muted">none</span>;
  const role = roleOf(props.keys, address);
  if (role && props.compact) {
    return (
      <span className="role" title={address}>
        {role}
      </span>
    );
  }
  return (
    <span className="address">
      {role ? <span className="role">{role}</span> : null}
      <code title={address}>{shortAddress(address)}</code>
      {props.copy ? <CopyButton text={address} what={`address ${role ? `of ${role}` : address}`} /> : null}
    </span>
  );
}

/** A secret shown masked until the person chooses to reveal it. */
export function Secret({ value, what }: { value: string; what: string }) {
  const [shown, setShown] = useState(false);
  return (
    <span className="secret">
      <code aria-label={shown ? undefined : `${what}, hidden`}>
        {shown ? value : `${value.slice(0, 4)}${"•".repeat(12)}${value.slice(-4)}`}
      </code>
      <button type="button" className="link" aria-pressed={shown} onClick={() => setShown(!shown)}>
        {shown ? "Hide" : "Reveal"}
      </button>
      <CopyButton text={value} what={what} />
    </span>
  );
}
