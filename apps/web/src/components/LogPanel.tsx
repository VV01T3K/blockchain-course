import type { Registry } from "../lib/chain.ts";
import { describeOutcome, explorerLink, formatTime, shortHash } from "../lib/format.ts";
import type { LogEntry } from "../lib/records.ts";
import { ExternalLink, OutcomeBadge, Section } from "./common.tsx";

type Props = {
  registry: Registry;
  entries: LogEntry[];
  setEntries: (next: LogEntry[] | ((previous: LogEntry[]) => LogEntry[])) => void;
};

/** The result of every transaction sent from this browser, newest first. */
export function LogPanel({ registry, entries, setEntries }: Props) {
  return (
    <Section
      title="Results"
      hint="Every transaction sent from this browser, newest first."
      className="results"
      actions={
        entries.length > 0 ? (
          <button
            type="button"
            className="link"
            onClick={() => {
              if (confirm("Clear the results? Pending transactions will no longer be followed.")) setEntries([]);
            }}
          >
            Clear
          </button>
        ) : null
      }
    >
      {entries.length === 0 ? (
        <p className="empty">No transactions yet. Results appear here as soon as you send one.</p>
      ) : (
        <ol className="log" aria-live="polite">
          {entries.map((entry) => {
            const hash = entry.outcome?.hash ?? entry.sent?.hash ?? null;
            return (
              <li key={entry.id}>
                <div className="log-head">
                  <OutcomeBadge outcome={entry.outcome} />
                  <span className="log-text">
                    <strong>{entry.actor}</strong> {entry.text}
                  </span>
                  <time className="num muted" dateTime={new Date(entry.time).toISOString()}>
                    {formatTime(entry.time)}
                  </time>
                </div>
                <p className="hint">
                  {entry.outcome
                    ? describeOutcome(entry.outcome)
                    : entry.sent
                      ? `Sent via ${entry.sent.endpoint}, waiting for a block…`
                      : "Signing and sending…"}
                  {hash ? (
                    <>
                      {" "}
                      <ExternalLink href={explorerLink(registry, "tx", hash)}>
                        <code title={hash}>{shortHash(hash)}</code>
                      </ExternalLink>
                    </>
                  ) : null}
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </Section>
  );
}
