/**
 * What the app remembers in the browser about its own transactions: the
 * results log and prepared transactions. Both survive a reload, so a
 * transaction that was sent before a reload can be looked up again.
 */
import type { Hex } from "viem";
import type { Broadcast, Outcome, PreparedTransaction } from "./chain.ts";

export type LogEntry = {
  id: string;
  time: number;
  /** Who signed it, or "Unsigned". */
  actor: string;
  text: string;
  /** The license it concerns, if any. */
  assetId?: Hex;
  /** null while the transaction is still in progress. */
  outcome: Outcome | null;
  /** Set once an endpoint has accepted the transaction. */
  sent?: Broadcast;
};

export type Attempt = {
  id: string;
  time: number;
  endpoint: string;
  outcome: Outcome | null;
  /** True once the endpoint accepted the bytes. */
  sent: boolean;
};

export type PreparedItem = {
  id: string;
  createdAt: number;
  title: string;
  transaction: PreparedTransaction;
  attempts: Attempt[];
};

export const asArray = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

/** The outcome for something that was still running when the page was reloaded, before it was sent. */
export const NOT_SENT: Outcome = {
  outcome: "FAILED",
  reason: "the page was reloaded before the transaction was sent",
  hash: null,
};
