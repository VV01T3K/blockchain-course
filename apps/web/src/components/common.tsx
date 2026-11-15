import { type ReactNode, useState } from "react";
import type { Outcome } from "../lib/chain.ts";

export function Section(props: { title: string; hint?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>{props.title}</h2>
          {props.hint ? <p className="hint">{props.hint}</p> : null}
        </div>
        {props.actions ? <div className="row">{props.actions}</div> : null}
      </header>
      {props.children}
    </section>
  );
}

export function OutcomeBadge({ outcome }: { outcome: Outcome | null }) {
  if (!outcome) return <span className="badge pending">PENDING…</span>;
  return <span className={`badge ${outcome.outcome.toLowerCase()}`}>{outcome.outcome}</span>;
}

export function StatusBadge({ status }: { status: "ACTIVE" | "REDEEMED" }) {
  return <span className={`badge status-${status.toLowerCase()}`}>{status}</span>;
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="link"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
    >
      {copied ? "Copied" : label}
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
