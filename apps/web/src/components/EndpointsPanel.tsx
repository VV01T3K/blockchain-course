import { useState } from "react";
import type { EndpointStatus } from "../App.tsx";
import type { Endpoint } from "../lib/chain.ts";
import { endpointHost } from "../lib/config.ts";
import { Section } from "./common.tsx";

type Props = {
  endpoints: Endpoint[];
  setEndpoints: (next: Endpoint[] | ((previous: Endpoint[]) => Endpoint[])) => void;
  status: Record<string, EndpointStatus>;
  defaults: Endpoint[];
};

/** Why a URL cannot be used as an endpoint, or null if it can. */
function urlProblem(text: string): string | null {
  try {
    const url = new URL(text.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? null : "The URL must start with http:// or https://.";
  } catch {
    return "This is not a URL. It looks like https://eth-sepolia.g.alchemy.com/v2/<key>.";
  }
}

/** The RPC endpoints used to reach the chain. Transactions use the first one that is on and reachable. */
export function EndpointsPanel({ endpoints, setEndpoints, status, defaults }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [showUrl, setShowUrl] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<boolean | null>(null);

  const reachable = (e: Endpoint) => e.enabled && status[e.id] !== undefined && "blockNumber" in (status[e.id] as EndpointStatus);
  const inUse = endpoints.find(reachable);
  const allGood = endpoints.length > 0 && endpoints.every((e) => !e.enabled || reachable(e)) && Boolean(inUse);

  const update = (id: string, change: Partial<Endpoint>) =>
    setEndpoints((previous) => previous.map((e) => (e.id === id ? { ...e, ...change } : e)));

  const startEdit = (endpoint: Endpoint) => {
    setEditing(endpoint.id);
    setUrl(endpoint.url);
    setShowUrl(false);
    setProblem(null);
  };

  return (
    <Section
      title="Endpoints"
      hint="Transactions use the first endpoint that is on and reachable."
      collapsible={{
        open: open ?? !allGood,
        onToggle: setOpen,
        summary: allGood && inUse ? `All reachable. Using ${inUse.name}.` : undefined,
      }}
      actions={
        <button type="button" className="link" onClick={() => setEndpoints(defaults)}>
          Reset
        </button>
      }
    >
      <ul className="accounts">
        {endpoints.map((endpoint) => {
          const state = status[endpoint.id];
          return (
            <li key={endpoint.id}>
              <div className="row between">
                <span className="row tight">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={endpoint.enabled}
                      onChange={(e) => update(endpoint.id, { enabled: e.target.checked })}
                    />
                    <strong>{endpoint.name}</strong>
                  </label>
                  {inUse?.id === endpoint.id ? <span className="badge success">IN USE</span> : null}
                </span>
                <span className="num">
                  {!endpoint.enabled ? (
                    <span className="muted">Off</span>
                  ) : !state ? (
                    <span className="muted">Checking…</span>
                  ) : "error" in state ? (
                    <span className="bad">{state.wrongChain ? "Wrong chain" : "Unreachable"}</span>
                  ) : (
                    `Block ${state.blockNumber}`
                  )}
                </span>
              </div>
              <div className="row tight">
                <code>{endpointHost(endpoint.url)}</code>
                {editing === endpoint.id ? null : (
                  <button type="button" className="link" onClick={() => startEdit(endpoint)} aria-label={`Edit URL of ${endpoint.name}`}>
                    Edit URL
                  </button>
                )}
              </div>
              {state && "error" in state && endpoint.enabled ? <p className="hint bad">{state.error}</p> : null}
              {editing === endpoint.id ? (
                <form
                  className="row tight"
                  noValidate
                  onSubmit={(event) => {
                    event.preventDefault();
                    const found = urlProblem(url);
                    setProblem(found);
                    if (found) return;
                    update(endpoint.id, { url: url.trim() });
                    setEditing(null);
                  }}
                >
                  <input
                    className="grow"
                    type={showUrl ? "url" : "password"}
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    aria-label={`URL of ${endpoint.name}`}
                    aria-invalid={problem ? true : undefined}
                  />
                  <button type="button" className="link" aria-pressed={showUrl} onClick={() => setShowUrl(!showUrl)}>
                    {showUrl ? "Hide" : "Show"}
                  </button>
                  <button type="submit">Save URL</button>
                  <button type="button" className="link" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                  {problem ? (
                    <p className="bad full" role="alert">
                      {problem}
                    </p>
                  ) : (
                    <p className="hint full">Hidden by default: the URL may contain an API key.</p>
                  )}
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
