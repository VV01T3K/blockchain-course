import type { Hex } from "viem";
import type { Broadcast, Outcome, PreparedTransaction } from "./chain.ts";

export type LogEntry = {
  id: string;
  time: number;
  actor: string;
  text: string;
  assetId?: Hex;
  outcome: Outcome | null;
  sent?: Broadcast;
};

export type Attempt = {
  id: string;
  time: number;
  endpoint: string;
  outcome: Outcome | null;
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

export const NOT_SENT: Outcome = {
  outcome: "FAILED",
  reason: "the page was reloaded before the transaction was sent",
  hash: null,
};
