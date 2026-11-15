/**
 * Browser storage for the app's own convenience data: keys, endpoint
 * settings, the operation log and prepared transactions. Nothing here is a
 * source of truth about assets; that is always read from the chain.
 */
import { useCallback, useEffect, useState } from "react";

/** JSON that keeps bigint values intact. */
export function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? { $bigint: v.toString() } : v));
}

export function deserialize<T>(text: string): T {
  return JSON.parse(text, (_key, v) =>
    v !== null && typeof v === "object" && typeof v.$bigint === "string" ? BigInt(v.$bigint) : v,
  );
}

function load<T>(key: string, fallback: T): T {
  try {
    const text = localStorage.getItem(key);
    return text === null ? fallback : deserialize<T>(text);
  } catch {
    return fallback;
  }
}

/** Like useState, but the value survives a page reload. */
export function usePersistentState<T>(key: string, fallback: T) {
  const [value, setValue] = useState<T>(() => load(key, fallback));

  // Switching to a different key (for example another contract) reloads.
  const [loadedKey, setLoadedKey] = useState(key);
  if (loadedKey !== key) {
    setLoadedKey(key);
    setValue(load(key, fallback));
  }

  useEffect(() => {
    if (loadedKey !== key) return;
    try {
      localStorage.setItem(key, serialize(value));
    } catch {
      // Storage full or unavailable: the app still works for this session.
    }
  }, [key, loadedKey, value]);

  const update = useCallback((next: T | ((previous: T) => T)) => setValue(next), []);
  return [value, update] as const;
}
