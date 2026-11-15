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

/** The servers used to reach the chain. The first one that works is used. */
export function EndpointsPanel({ endpoints, setEndpoints, status, defaults }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const inUse = endpoints.find((e) => e.enabled && status[e.id] && "blockNumber" in (status[e.id] as EndpointStatus));

  const update = (id: string, change: Partial<Endpoint>) =>
    setEndpoints((previous) => previous.map((e) => (e.id === id ? { ...e, ...change } : e)));

  return (
    <Section
      title="Endpoints"
      hint="Independent servers for the same network. Operations use the first one that is switched on and reachable; if it fails, the next takes over."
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
                <label className="check">
                  <input
                    type="checkbox"
                    checked={endpoint.enabled}
                    onChange={(e) => update(endpoint.id, { enabled: e.target.checked })}
                  />
                  <strong>{endpoint.name}</strong>
                  {inUse?.id === endpoint.id ? <span className="badge success">IN USE</span> : null}
                </label>
                <span>
                  {!endpoint.enabled ? (
                    <span className="bad">switched off</span>
                  ) : !state ? (
                    "checking…"
                  ) : "error" in state ? (
                    <span className="bad" title={state.error}>
                      unreachable
                    </span>
                  ) : (
                    `block ${state.blockNumber}`
                  )}
                </span>
              </div>
              <div className="row tight">
                <code>{endpointHost(endpoint.url)}</code>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setEditing(editing === endpoint.id ? null : endpoint.id);
                    setUrl(endpoint.url);
                  }}
                >
                  Change address
                </button>
              </div>
              {state && "error" in state && endpoint.enabled ? <p className="hint bad">{state.error}</p> : null}
              {editing === endpoint.id ? (
                <form
                  className="row tight"
                  onSubmit={(event) => {
                    event.preventDefault();
                    update(endpoint.id, { url: url.trim() });
                    setEditing(null);
                  }}
                >
                  <input
                    type="password"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    autoComplete="off"
                    aria-label={`Address of ${endpoint.name}`}
                  />
                  <button type="submit">Save</button>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
