import { useEffect, useState } from "react";

export function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? { $bigint: v.toString() } : v));
}

export function deserialize<T>(text: string): T {
  return JSON.parse(text, (_key, v) =>
    v !== null && typeof v === "object" && typeof v.$bigint === "string" ? BigInt(v.$bigint) : v,
  );
}

function readStored<T>(key: string, fallback: T, sanitize?: (stored: unknown) => T): T {
  try {
    const text = localStorage.getItem(key);
    if (text === null) return fallback;
    const parsed = deserialize<unknown>(text);
    return sanitize ? sanitize(parsed) : (parsed as T);
  } catch {
    return fallback;
  }
}

export function usePersistentState<T>(key: string, fallback: T, sanitize?: (stored: unknown) => T) {
  const [value, setValue] = useState<T>(() => readStored(key, fallback, sanitize));

  useEffect(() => {
    try {
      localStorage.setItem(key, serialize(value));
    } catch {
      // Storage full or unavailable: the value still holds for this session.
    }
  }, [key, value]);

  return [value, setValue] as const;
}
