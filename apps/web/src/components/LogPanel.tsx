import type { LogEntry } from "../App.tsx";
import type { Registry } from "../lib/chain.ts";
import { describeOutcome, explorerLink, formatTime, shortHash } from "../lib/format.ts";
import { ExternalLink, OutcomeBadge, Section } from "./common.tsx";

type Props = { registry: Registry; entries: LogEntry[]; onClear: () => void };

/** The result of every operation tried from this browser, newest first. */
export function LogPanel({ registry, entries, onClear }: Props) {
  return (
    <Section
      title="Results"
      hint="Every operation tried from this browser, newest first."
      actions={
        entries.length > 0 ? (
          <button type="button" className="link" onClick={onClear}>
            Clear
          </button>
        ) : null
      }
    >
      {entries.length === 0 ? (
        <p className="hint">No operations yet.</p>
      ) : (
        <ol className="log" aria-live="polite">
          {entries.map((entry) => {
            const hash = entry.outcome?.hash ?? null;
            return (
              <li key={entry.id}>
                <div className="row between">
                  <span>
                    <OutcomeBadge outcome={entry.outcome} /> <strong>{entry.actor}</strong>: {entry.text}
                  </span>
                  <span className="hint">{formatTime(entry.time)}</span>
                </div>
                <p className="hint">
                  {entry.outcome ? describeOutcome(entry.outcome) : "waiting for the chain…"}
                  {hash ? (
                    <>
                      {" "}
                      ·{" "}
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
