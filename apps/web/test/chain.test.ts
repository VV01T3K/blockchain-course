import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetRegistryAbi } from "@blockchain-course/contracts";
import { type Hex, encodeFunctionData, keccak256, parseEther, parseGwei, parseTransaction } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import {
  type Endpoint,
  EndpointRejectionError,
  type Operation,
  type PreparedTransaction,
  type Registry,
  assetIdToUuid,
  clientFor,
  compareEndpoints,
  executeOperation,
  isEndpointFailure,
  listAssets,
  newAssetId,
  readAsset,
  readHistory,
  readIssuer,
  readOwner,
  recoverSigner,
  resolveTransaction,
  sendEth,
  sendPrepared,
  signOperation,
  unsignedOperation,
  uuidToAssetId,
  withFailover,
} from "../src/lib/chain.ts";
import { parsePrivateKey, sanitizeKeyStore } from "../src/lib/identities.ts";
import { DEAD_URL, rpcError, rpcResult, startLocalChain, startProxy, waitUntil } from "./localChain.ts";

let chain: Awaited<ReturnType<typeof startLocalChain>>;
let registry: Registry;
/** The block the current registry was deployed in. */
let deployedAt: bigint;
let rpc1: Endpoint;
let rpc2: Endpoint;
let alice: PrivateKeyAccount;
let bob: PrivateKeyAccount;
let charlie: PrivateKeyAccount;

beforeAll(async () => {
  chain = await startLocalChain();
  rpc1 = chain.endpoint("rpc1");
  rpc2 = chain.endpoint("rpc2", chain.url.replace("127.0.0.1", "localhost"));
  alice = await chain.newUser();
  bob = await chain.newUser();
  charlie = await chain.newUser();
});
afterAll(() => chain.stop());
beforeEach(async () => {
  const deployed = await chain.deploy();
  registry = { chain: deployed.chain, address: deployed.address };
  deployedAt = deployed.blockNumber;
});

const client = () => clientFor(registry, rpc1);
const state = async (id: Hex) => {
  const asset = await readAsset(client(), registry, id);
  return asset ? [asset.owner, asset.status] : null;
};
const run = (account: PrivateKeyAccount, operation: Operation, endpoints = [rpc1, rpc2]) =>
  executeOperation(registry, endpoints, account, operation).then((r) => r.outcome);
const issue = async (to: PrivateKeyAccount, label = "asset") => {
  const assetId = newAssetId();
  const outcome = await run(chain.issuer, { kind: "issue", assetId, to: to.address, label });
  expect(outcome.outcome).toBe("SUCCESS");
  return assetId;
};

describe("asset ids", () => {
  test("a UUID round-trips through the contract's 16-byte form", () => {
    const uuid = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    expect(uuidToAssetId(uuid)).toBe("0x3f2504e04f8941d39a0c0305e82c3301");
    expect(assetIdToUuid(uuidToAssetId(uuid))).toBe(uuid);
  });

  test("something that is not a UUID is refused", () => {
    expect(() => uuidToAssetId("A1")).toThrow(/not a UUID/);
  });
});

describe("basic operations (T1-T6)", () => {
  test("T1/T2: issue, then read id, owner and status", async () => {
    const a1 = await issue(alice, "A1");

    expect(await readAsset(client(), registry, a1)).toEqual({
      id: a1,
      owner: alice.address,
      status: "ACTIVE",
      label: "A1",
    });
    expect(await readIssuer(client(), registry)).toBe(chain.issuer.address);
  });

  test("an unknown asset reads as null", async () => {
    expect(await readAsset(client(), registry, newAssetId())).toBeNull();
  });

  test("T3: transfer by the owner succeeds", async () => {
    const a1 = await issue(alice);

    const outcome = await run(alice, { kind: "transfer", assetId: a1, to: bob.address });

    expect(outcome).toMatchObject({ outcome: "SUCCESS", endpoint: "rpc1" });
    expect(await state(a1)).toEqual([bob.address, "ACTIVE"]);
  });

  test("T4: transfer by a non-owner is sent, then rejected by the contract", async () => {
    const a1 = await issue(alice);
    await run(alice, { kind: "transfer", assetId: a1, to: bob.address });
    const before = await client().getTransactionCount({ address: charlie.address });

    const outcome = await run(charlie, { kind: "transfer", assetId: a1, to: charlie.address });

    expect(outcome).toMatchObject({ outcome: "REJECTED", stage: "reverted" });
    expect(outcome.outcome === "REJECTED" && outcome.reason).toMatch(/^NotOwner: /);
    // It really reached the chain: Charlie's account nonce moved.
    expect(await client().getTransactionCount({ address: charlie.address })).toBe(before + 1);
    expect(await state(a1)).toEqual([bob.address, "ACTIVE"]);
  });

  test("T5/T6: redeem succeeds once; later redeem and transfer are rejected", async () => {
    const a1 = await issue(bob);

    expect(await run(bob, { kind: "redeem", assetId: a1 })).toMatchObject({ outcome: "SUCCESS" });
    expect(await state(a1)).toEqual([bob.address, "REDEEMED"]);

    const again = await run(bob, { kind: "redeem", assetId: a1 });
    expect(again).toMatchObject({ outcome: "REJECTED", stage: "reverted" });
    expect(again.outcome === "REJECTED" && again.reason).toMatch(/^AssetNotActive: /);

    const move = await run(bob, { kind: "transfer", assetId: a1, to: charlie.address });
    expect(move).toMatchObject({ outcome: "REJECTED", stage: "reverted" });
    expect(await state(a1)).toEqual([bob.address, "REDEEMED"]);
  });

  test("issuing by someone other than the issuer is rejected", async () => {
    const assetId = newAssetId();
    const outcome = await run(alice, { kind: "issue", assetId, to: alice.address, label: "x" });

    expect(outcome.outcome === "REJECTED" && outcome.reason).toMatch(/^NotIssuer: /);
    expect(await state(assetId)).toBeNull();
  });

  test("an account with no funds gets a clear failure, not a hang", async () => {
    const a1 = await issue(alice);
    const broke = await chain.newUser();
    await chain.admin.setBalance({ address: broke.address, value: 0n });

    const outcome = await run(broke, { kind: "transfer", assetId: a1, to: bob.address });

    expect(outcome.outcome).not.toBe("SUCCESS");
    expect(await state(a1)).toEqual([alice.address, "ACTIVE"]);
  });
});

describe("authorization and replay (T7, T8)", () => {
  test("T7: an operation with no signature is refused", async () => {
    const a2 = await issue(alice);
    const tx = await unsignedOperation(client(), registry, alice.address, {
      kind: "transfer",
      assetId: a2,
      to: bob.address,
    });
    expect(tx.signer).toBeNull();

    const outcome = await sendPrepared(registry, [rpc1], tx);

    expect(outcome).toMatchObject({ outcome: "REJECTED", stage: "refused" });
    expect(outcome.outcome === "REJECTED" && outcome.reason).toMatch(/^the transaction has no signature \(/);
    expect(await state(a2)).toEqual([alice.address, "ACTIVE"]);
  });

  test("T7: an operation signed by another user is rejected", async () => {
    const a2 = await issue(alice);
    const tx = await signOperation(client(), registry, charlie, {
      kind: "transfer",
      assetId: a2,
      to: bob.address,
    });
    expect(tx.predictedRejection).toMatch(/^NotOwner: /);

    const outcome = await sendPrepared(registry, [rpc1], tx);

    expect(outcome).toMatchObject({ outcome: "REJECTED", stage: "reverted" });
    expect(await state(a2)).toEqual([alice.address, "ACTIVE"]);
  });

  test("T7/T8: the owner's signed operation works once; the same bytes are rejected after", async () => {
    const a2 = await issue(alice);
    const tx = await signOperation(client(), registry, alice, {
      kind: "transfer",
      assetId: a2,
      to: bob.address,
    });
    expect(tx.hash).toBe(keccak256(tx.raw));

    const first = await sendPrepared(registry, [rpc1], tx);
    expect(first).toMatchObject({ outcome: "SUCCESS", hash: tx.hash });
    expect(await state(a2)).toEqual([bob.address, "ACTIVE"]);

    // Survives being stored as text, as the app does between T7 and T8.
    const stored: PreparedTransaction = JSON.parse(JSON.stringify(tx));
    const replay = await sendPrepared(registry, [rpc2], stored);

    expect(replay).toMatchObject({ outcome: "REJECTED", stage: "refused" });
    expect(replay.outcome === "REJECTED" && replay.reason).toMatch(/already included in block/);
    expect((await readHistory(client(), registry, a2)).length).toBe(2);
    expect(await state(a2)).toEqual([bob.address, "ACTIVE"]);
  });

  test("T8: the replay stays rejected after the asset returns to the signer", async () => {
    const a2 = await issue(alice);
    const tx = await signOperation(client(), registry, alice, {
      kind: "transfer",
      assetId: a2,
      to: bob.address,
    });
    await sendPrepared(registry, [rpc1], tx);
    await run(bob, { kind: "transfer", assetId: a2, to: alice.address });

    const replay = await sendPrepared(registry, [rpc1], tx);

    expect(replay.outcome).toBe("REJECTED");
    expect(await state(a2)).toEqual([alice.address, "ACTIVE"]);
  });
});

describe("history and listing (T9)", () => {
  test("T9: history has every operation in order with all fields", async () => {
    const a3 = await issue(alice);
    await run(alice, { kind: "transfer", assetId: a3, to: bob.address });
    await run(bob, { kind: "transfer", assetId: a3, to: charlie.address });
    await run(charlie, { kind: "redeem", assetId: a3 });

    const history = await readHistory(client(), registry, a3);

    expect(history.map((h) => [h.opId, h.type, h.assetId, h.from, h.to])).toEqual([
      [1n, "ISSUE", a3, null, alice.address],
      [2n, "TRANSFER", a3, alice.address, bob.address],
      [3n, "TRANSFER", a3, bob.address, charlie.address],
      [4n, "REDEEM", a3, charlie.address, null],
    ]);
    expect(history.every((h) => h.timestamp > 1_600_000_000)).toBe(true);
    expect(await state(a3)).toEqual([charlie.address, "REDEEMED"]);
  });

  test("all assets are listed from the chain", async () => {
    const first = await issue(alice, "A1");
    const second = await issue(bob, "A2");
    await run(bob, { kind: "redeem", assetId: second });

    expect(await listAssets(client(), registry)).toEqual([
      { id: first, owner: alice.address, status: "ACTIVE", label: "A1" },
      { id: second, owner: bob.address, status: "REDEEMED", label: "A2" },
    ]);
  });
});

describe("endpoints (T11, T12)", () => {
  test("T11: every endpoint reports the same state, latest and final", async () => {
    const a4 = await issue(alice, "A4");
    await run(alice, { kind: "transfer", assetId: a4, to: bob.address });

    const { views, sharedFinalized } = await compareEndpoints(registry, [rpc1, rpc2], a4, deployedAt);

    expect(views.map((v) => v.endpoint.id)).toEqual(["rpc1", "rpc2"]);
    for (const view of views) {
      if ("error" in view.latest) throw new Error(view.latest.error);
      if ("error" in view.finalized) throw new Error(view.finalized.error);
      expect(view.latest.asset).toMatchObject({ owner: bob.address, status: "ACTIVE" });
      expect(view.latest.blockNumber).toBeGreaterThan(deployedAt);
      // A simulated chain finalizes every block at once.
      expect(view.finalized.blockNumber).toBe(view.latest.blockNumber);
      expect(view.finalized.blockHash).toMatch(/^0x[0-9a-f]{64}$/);
      expect(view.finalized.asset).toMatchObject({ owner: bob.address, status: "ACTIVE" });
    }
    expect(sharedFinalized).toMatchObject({ status: "agree" });
    expect(sharedFinalized?.readings).toHaveLength(2);
  });

  test("T12: with the first endpoint down, operations go through the second", async () => {
    const a4 = await issue(bob);
    const endpoints = [chain.deadEndpoint("rpc1"), rpc2];

    const outcome = await run(bob, { kind: "transfer", assetId: a4, to: charlie.address }, endpoints);

    expect(outcome).toMatchObject({ outcome: "SUCCESS", endpoint: "rpc2" });
    expect(await state(a4)).toEqual([charlie.address, "ACTIVE"]);
  });

  test("T12: a disabled endpoint is not used at all", async () => {
    const used = await withFailover(registry, [{ ...rpc1, enabled: false }, rpc2], async (_c, e) => e.id);
    expect(used.value).toBe("rpc2");
  });

  test("an unreachable endpoint shows as an error next to the working one", async () => {
    const a4 = await issue(alice);

    const { views, sharedFinalized } = await compareEndpoints(registry, [chain.deadEndpoint(), rpc2], a4);

    expect("error" in views[0]!.latest).toBe(true);
    expect("error" in views[0]!.finalized).toBe(true);
    expect("error" in views[1]!.latest).toBe(false);
    // Only one endpoint reported a final block: there is nothing to compare.
    expect(sharedFinalized).toBeNull();
  });

  test("with every endpoint down the result is FAILED, not REJECTED", async () => {
    const outcome = await run(
      alice,
      { kind: "transfer", assetId: newAssetId(), to: bob.address },
      [chain.deadEndpoint("a"), chain.deadEndpoint("b")],
    );

    expect(outcome.outcome).toBe("FAILED");
    expect(outcome.outcome === "FAILED" && outcome.reason).toMatch(/No endpoint is reachable/);
  });

  test("a rejection by the contract is final and is not retried on the next endpoint", async () => {
    const a4 = await issue(alice);
    const before = await client().getTransactionCount({ address: charlie.address });

    await run(charlie, { kind: "transfer", assetId: a4, to: charlie.address });

    expect(await client().getTransactionCount({ address: charlie.address })).toBe(before + 1);
  });
});

describe("conflicting operations (T13)", () => {
  const conflicting = async (a5: Hex) => {
    const nonce = await client().getTransactionCount({ address: alice.address });
    const toBob = await signOperation(
      client(),
      registry,
      alice,
      { kind: "transfer", assetId: a5, to: bob.address },
      { nonce },
    );
    const toCharlie = await signOperation(
      client(),
      registry,
      alice,
      { kind: "transfer", assetId: a5, to: charlie.address },
      { nonce },
    );
    return { toBob, toCharlie };
  };

  test("T13: two signed transfers with the same nonce, sent via two endpoints: one wins", async () => {
    const a5 = await issue(alice, "A5");
    const { toBob, toCharlie } = await conflicting(a5);
    expect(toBob.predictedRejection).toBeNull();
    expect(toCharlie.predictedRejection).toBeNull();

    const outcomes = await Promise.all([
      sendPrepared(registry, [rpc1], toBob),
      sendPrepared(registry, [rpc2], toCharlie),
    ]);

    expect(outcomes.map((o) => o.outcome).toSorted()).toEqual(["REJECTED", "SUCCESS"]);
    const winner = outcomes[0].outcome === "SUCCESS" ? bob : charlie;
    expect(await state(a5)).toEqual([winner.address, "ACTIVE"]);
    expect((await readHistory(client(), registry, a5)).length).toBe(2);
  });

  test("T13: when both wait in the queue, the one left out is reported as not included", async () => {
    const a5 = await issue(alice, "A5");
    const { toBob } = await conflicting(a5);

    // A competing transfer to Charlie with the same nonce and a higher fee,
    // as a second endpoint's queue might hold on a public network.
    const competing: PreparedTransaction = await (async () => {
      const fees = await client().estimateFeesPerGas();
      const raw = await alice.signTransaction({
        chainId: registry.chain.id,
        type: "eip1559",
        to: registry.address,
        data: encodeFunctionData({
          abi: assetRegistryAbi,
          functionName: "transfer",
          args: [a5, charlie.address],
        }),
        nonce: toBob.nonce,
        gas: 300_000n,
        maxFeePerGas: fees.maxFeePerGas * 3n + parseGwei("10"),
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas * 3n + parseGwei("10"),
      });
      return {
        raw,
        hash: keccak256(raw),
        signer: alice.address,
        from: alice.address,
        nonce: toBob.nonce,
        operation: { kind: "transfer", assetId: a5, to: charlie.address },
        predictedRejection: null,
      };
    })();

    await chain.admin.setAutomine(false);
    try {
      // Each send reports when an endpoint has accepted it, so the test
      // waits for exactly that instead of guessing with sleeps.
      const broadcast = () => {
        let accepted!: () => void;
        const promise = new Promise<void>((resolve) => {
          accepted = resolve;
        });
        return { promise, onBroadcast: () => accepted() };
      };
      const bobSent = broadcast();
      const first = sendPrepared(registry, [rpc1], toBob, { onBroadcast: bobSent.onBroadcast });
      await bobSent.promise;
      const charlieSent = broadcast();
      const second = sendPrepared(registry, [rpc2], competing, { onBroadcast: charlieSent.onBroadcast });
      await charlieSent.promise;
      // Not in a block yet: both are still followed as pending.
      expect(await resolveTransaction(registry, [rpc1], competing.hash as Hex)).toBeNull();

      await chain.admin.mine({ blocks: 1 });

      expect(await first).toMatchObject({ outcome: "REJECTED", stage: "not-included" });
      expect(await second).toMatchObject({ outcome: "SUCCESS" });
      // Looked up later, e.g. after a reload, the same is reported.
      expect(
        await resolveTransaction(registry, [rpc1], toBob.hash as Hex, { from: alice.address, nonce: toBob.nonce }),
      ).toMatchObject({ outcome: "REJECTED", stage: "not-included" });
      expect(await resolveTransaction(registry, [rpc1], competing.hash as Hex)).toMatchObject({ outcome: "SUCCESS" });
    } finally {
      await chain.admin.setAutomine(true);
    }
    expect(await state(a5)).toEqual([charlie.address, "ACTIVE"]);
  });
});

describe("reads by id and signature checks (T2, T7)", () => {
  test("T2: the owner is read straight from the id", async () => {
    const a1 = await issue(alice);

    expect(await readOwner(client(), registry, a1)).toBe(alice.address);
    expect(await readOwner(client(), registry, newAssetId())).toBeNull();
  });

  test("T7: the signer is recovered from the signed bytes alone", async () => {
    const a2 = await issue(alice);
    const operation: Operation = { kind: "transfer", assetId: a2, to: bob.address };

    const byOwner = await signOperation(client(), registry, alice, operation);
    const byOther = await signOperation(client(), registry, charlie, operation);
    const unsigned = await unsignedOperation(client(), registry, alice.address, operation);

    expect(await recoverSigner(byOwner.raw)).toBe(alice.address);
    expect(await recoverSigner(byOther.raw)).toBe(charlie.address);
    expect(await recoverSigner(unsigned.raw)).toBeNull();
  });

  test("a predicted revert gets a small fixed gas limit; issuing gets more", async () => {
    const a2 = await issue(alice);
    const move = await signOperation(client(), registry, charlie, { kind: "transfer", assetId: a2, to: bob.address });
    const dupe = await signOperation(client(), registry, chain.issuer, {
      kind: "issue",
      assetId: a2,
      to: bob.address,
      label: "x",
    });

    expect(move.predictedRejection).toMatch(/^NotOwner: /);
    expect(dupe.predictedRejection).toMatch(/^AssetAlreadyExists: /);
    expect(parseTransaction(move.raw).gas).toBe(120_000n);
    expect(parseTransaction(dupe.raw).gas).toBe(200_000n);
  });
});

describe("keys", () => {
  test("a key outside the curve's range, such as all zeros, is refused", () => {
    expect(() => parsePrivateKey(`0x${"0".repeat(64)}`)).toThrow(/not a valid private key/);
    expect(() => parsePrivateKey(`0x${"f".repeat(64)}`)).toThrow(/not a valid private key/);
    expect(() => parsePrivateKey("0x1234")).toThrow(/64 hexadecimal/);
    expect(parsePrivateKey(` ${"AB".repeat(32)} `)).toBe(`0x${"ab".repeat(32)}`);
  });

  test("damaged stored keys are dropped, good ones kept", () => {
    const good = `0x${"11".repeat(32)}` as const;
    expect(sanitizeKeyStore({ Alice: good, Bob: `0x${"0".repeat(64)}`, Charlie: 42, Mallory: good })).toEqual({
      Alice: good,
    });
    expect(sanitizeKeyStore("nonsense")).toEqual({});
  });
});

describe("payments", () => {
  test("ETH is sent, followed to its block, and its hash reported as soon as it is sent", async () => {
    const recipient = await chain.newUser();
    const before = await client().getBalance({ address: recipient.address });
    let broadcast: Hex | null = null;

    const outcome = await sendEth(registry, [chain.deadEndpoint(), rpc2], alice, recipient.address, parseEther("0.01"), {
      onBroadcast: ({ hash }) => {
        broadcast = hash;
      },
    });

    expect(outcome).toMatchObject({ outcome: "SUCCESS", endpoint: "rpc2" });
    expect(outcome.outcome === "SUCCESS" && outcome.hash).toBe(broadcast as unknown as Hex);
    expect(await client().getBalance({ address: recipient.address })).toBe(before + parseEther("0.01"));
  });

  test("a payment the account cannot afford fails without a hash", async () => {
    const broke = await chain.newUser();
    await chain.admin.setBalance({ address: broke.address, value: 0n });

    const outcome = await sendEth(registry, [rpc1], broke, alice.address, parseEther("1"));

    expect(outcome).toMatchObject({ outcome: "FAILED", hash: null });
  });
});

describe("misbehaving endpoints (T12)", () => {
  let proxy: ReturnType<typeof startProxy>;
  beforeAll(() => {
    proxy = startProxy(chain.url);
  });
  afterAll(() => proxy.stop());
  beforeEach(() => proxy.handle(null));

  test("a rate limit (-32005) counts as the endpoint failing, so the next one is used", async () => {
    const a1 = await issue(alice);
    proxy.handle((call) => rpcError(call, -32005, "daily request limit reached"));

    const read = await withFailover(registry, [proxy.endpoint("limited"), rpc2], (c) => readAsset(c, registry, a1));
    const outcome = await run(alice, { kind: "transfer", assetId: a1, to: bob.address }, [proxy.endpoint("limited"), rpc2]);

    expect(read.endpoint.id).toBe("rpc2");
    expect(proxy.requests("eth_call")).toBeGreaterThan(0);
    expect(outcome).toMatchObject({ outcome: "SUCCESS", endpoint: "rpc2" });
  });

  test("node errors (-32603, -32002), HTTP 402 and non-JSON answers are endpoint failures", async () => {
    const answers: Record<string, () => Response> = {
      internal: () => rpcError({ jsonrpc: "2.0", id: 1, method: "" }, -32603, "internal error"),
      unavailable: () => rpcError({ jsonrpc: "2.0", id: 1, method: "" }, -32002, "resource unavailable"),
      unpaid: () => new Response("payment required", { status: 402 }),
      html: () => new Response("<html>maintenance</html>", { status: 200, headers: { "content-type": "text/html" } }),
    };
    for (const [name, answer] of Object.entries(answers)) {
      proxy.handle((call) => (call.method === "eth_blockNumber" ? answer() : undefined));
      const error = await clientFor(registry, proxy.endpoint(name))
        .getBlockNumber({ cacheTime: 0 })
        .then(() => null, (e: unknown) => e);
      expect({ name, failure: isEndpointFailure(error) }).toEqual({ name, failure: true });
    }
  });

  test("a refusal names the endpoint that refused, not the first one in the list", async () => {
    const a2 = await issue(alice);
    const tx = await unsignedOperation(client(), registry, alice.address, {
      kind: "transfer",
      assetId: a2,
      to: bob.address,
    });

    const outcome = await sendPrepared(registry, [chain.deadEndpoint("rpc1"), rpc2], tx);

    expect(outcome).toMatchObject({ outcome: "REJECTED", stage: "refused", endpoint: "rpc2" });
  });

  test("a chain answer from withFailover carries the endpoint that gave it", async () => {
    const error = await withFailover(registry, [chain.deadEndpoint("rpc1"), rpc2], (c) =>
      c.readContract({ address: registry.address, abi: assetRegistryAbi, functionName: "getAsset", args: [newAssetId()] }),
    ).then(() => null, (e: unknown) => e);

    expect(error).toBeInstanceOf(EndpointRejectionError);
    expect((error as EndpointRejectionError).endpoint.id).toBe("rpc2");
  });

  test("a short outage while waiting for the block does not end the wait", async () => {
    const a1 = await issue(alice);
    let sent = false;
    let blips = 0;
    proxy.handle((call) => {
      if (call.method === "eth_sendRawTransaction") sent = true;
      else if (sent && call.method === "eth_getTransactionReceipt" && blips < 3) {
        blips++;
        return new Response("bad gateway", { status: 502 });
      }
      return undefined;
    });

    const outcome = await run(alice, { kind: "transfer", assetId: a1, to: bob.address }, [proxy.endpoint("flaky")]);

    expect(blips).toBe(3);
    expect(outcome).toMatchObject({ outcome: "SUCCESS", endpoint: "flaky" });
  });

  test("T14: endpoints at different final heights are compared at the lower one", async () => {
    const a4 = await issue(alice, "A4");
    const issuedIn = await client().getBlockNumber({ cacheTime: 0 });
    await run(alice, { kind: "transfer", assetId: a4, to: bob.address });
    // This endpoint's final block lags behind: it is still the one that issued A4.
    const lagged = `0x${issuedIn.toString(16)}`;
    proxy.handle((call, forward) =>
      call.method === "eth_getBlockByNumber" && call.params?.[0] === "finalized"
        ? forward({ ...call, params: [lagged, ...(call.params?.slice(1) ?? [])] }).then((a) => rpcResult(call, a.result))
        : undefined,
    );

    const { views, sharedFinalized } = await compareEndpoints(registry, [rpc1, proxy.endpoint("lagging")], a4, deployedAt);

    const [own, lagging] = views.map((v) => v.finalized);
    if (!own || "error" in own || !lagging || "error" in lagging) throw new Error("final block not read");
    expect(own.asset?.owner).toBe(bob.address);
    expect(lagging.blockNumber).toBe(issuedIn);
    expect(lagging.asset?.owner).toBe(alice.address);
    // At the shared height both report the same block and the same owner.
    expect(sharedFinalized?.blockNumber).toBe(issuedIn);
    expect(sharedFinalized?.status).toBe("agree");
    for (const r of sharedFinalized?.readings ?? []) {
      if ("error" in r.reading) throw new Error(r.reading.error);
      expect(r.reading.asset?.owner).toBe(alice.address);
      expect(r.reading.blockHash).toBe(lagging.blockHash);
    }
  });

  test("T14: a different block hash at the shared height is a disagreement", async () => {
    const a4 = await issue(alice);
    const forged = `0x${"ab".repeat(32)}`;
    proxy.handle((call, forward) =>
      call.method === "eth_getBlockByNumber"
        ? forward(call).then((a) => rpcResult(call, { ...(a.result as object), hash: forged }))
        : undefined,
    );

    const { sharedFinalized } = await compareEndpoints(registry, [rpc1, proxy.endpoint("forked")], a4, deployedAt);

    expect(sharedFinalized?.status).toBe("disagree");
  });

  test("before the contract was deployed, the asset reads as absent, not as an error", async () => {
    const a4 = await issue(alice);
    proxy.handle((call, forward) =>
      call.method === "eth_getBlockByNumber" && call.params?.[0] === "finalized"
        ? forward({ ...call, params: ["0x1", ...(call.params?.slice(1) ?? [])] }).then((a) => rpcResult(call, a.result))
        : undefined,
    );

    const { views } = await compareEndpoints(registry, [proxy.endpoint("early")], a4, deployedAt);

    expect(views[0]?.finalized).toMatchObject({ blockNumber: 1n, asset: null });
  });

  test("compareEndpoints deduplicates identical URLs and reports incomplete on failed shared-height reads", async () => {
    const a4 = await issue(alice);
    const issuedAt = await client().getBlockNumber();
    const dupes = await compareEndpoints(registry, [rpc1, { ...rpc1, id: "rpc1-copy", name: "RPC 1 copy" }], a4, deployedAt);
    expect(dupes.views.length).toBe(2);
    expect(dupes.sharedFinalized).toBeNull();

    // Advance by 1 block so lagging (at issuedAt) and flaky (at issuedAt+1) have different final heights,
    // and have flaky fail when re-read at the shared lower height.
    await run(alice, { kind: "transfer", assetId: a4, to: bob.address });
    const issuedHex = `0x${issuedAt.toString(16)}`;
    proxy.handle((call, forward) =>
      call.method === "eth_getBlockByNumber" && call.params?.[0] === "finalized"
        ? forward({ ...call, params: [issuedHex, ...(call.params?.slice(1) ?? [])] }).then((a) => rpcResult(call, a.result))
        : undefined,
    );
    const flaky = startProxy(chain.url);
    try {
      flaky.handle((call) =>
        call.method === "eth_getBlockByNumber" && call.params?.[0] === issuedHex
          ? rpcError(call, -32000, "missing trie node")
          : undefined,
      );
      const { sharedFinalized } = await compareEndpoints(
        registry,
        [proxy.endpoint("lagging"), flaky.endpoint("flaky-shared")],
        a4,
        deployedAt,
      );
      expect(sharedFinalized?.blockNumber).toBe(issuedAt);
      expect(sharedFinalized?.status).toBe("incomplete");
    } finally {
      flaky.stop();
    }
  });

  test("JSON-RPC -32603 nonce refusal does not fail over to the second endpoint", async () => {
    const a4 = await issue(alice);
    const tx = await signOperation(client(), registry, alice, { kind: "transfer", assetId: a4, to: bob.address });
    proxy.handle((call) =>
      call.method === "eth_sendRawTransaction" ? rpcError(call, -32603, "nonce too low") : undefined,
    );
    const second = startProxy(chain.url);
    try {
      const outcome = await sendPrepared(registry, [proxy.endpoint("primary"), second.endpoint("backup")], tx);
      expect(outcome).toMatchObject({ outcome: "REJECTED", stage: "refused", endpoint: "primary" });
      expect(second.requests("eth_sendRawTransaction")).toBe(0);
    } finally {
      second.stop();
    }
  });

  test("resolveTransaction finds a mined receipt on RPC 2 when RPC 1 is responsive but lagging", async () => {
    const a4 = await issue(alice);
    const tx = await signOperation(client(), registry, alice, { kind: "transfer", assetId: a4, to: bob.address });
    const sent = await sendPrepared(registry, [rpc1], tx);
    expect(sent.outcome).toBe("SUCCESS");

    proxy.handle((call) => (call.method === "eth_getTransactionReceipt" ? rpcResult(call, null) : undefined));
    const resolved = await resolveTransaction(registry, [proxy.endpoint("lagging"), rpc1], tx.hash as Hex, {
      from: alice.address,
      nonce: tx.nonce,
    });
    expect(resolved).toMatchObject({ outcome: "SUCCESS", hash: tx.hash });
  });
});

describe("command-line inspector", () => {
  const SCRIPT = join(import.meta.dir, "..", "..", "..", "packages", "contracts", "scripts", "inspect.ts");
  let proxy: ReturnType<typeof startProxy>;
  beforeAll(() => {
    proxy = startProxy(chain.url);
  });
  afterAll(() => proxy.stop());

  /** Run inspect.ts with only the given settings, away from the repository's .env. */
  const inspect = async (args: string[], env: Record<string, string>) => {
    const cwd = mkdtempSync(join(tmpdir(), "inspect-"));
    const child = Bun.spawn(["bun", SCRIPT, ...args, "--address", registry.address], {
      cwd,
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, code, cwd };
  };

  test("works through the second endpoint when RPC_URL is down, and names known addresses", async () => {
    const a1 = await issue(alice, "INS");
    await run(alice, { kind: "transfer", assetId: a1, to: bob.address });

    const result = await inspect([assetIdToUuid(a1)], {
      RPC_URL: DEAD_URL,
      RPC_URL_2: chain.url,
      ALICE: alice.address,
      BOB: bob.address,
    });

    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`Owner:     Bob (${bob.address}), status ACTIVE`);
    expect(result.stdout).toMatch(/#2 TRANSFER .* from Alice \(0x[0-9a-fA-F]{40}\) to Bob/);
    expect(result.stdout).toContain(assetIdToUuid(a1));
    expect(result.stdout).toMatch(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
  }, 30_000);

  test("skips an endpoint on another chain and compares the rest, latest and final", async () => {
    const a1 = await issue(alice);
    proxy.handle((call) => (call.method === "eth_chainId" ? rpcResult(call, "0x1") : undefined));
    const names = join(mkdtempSync(join(tmpdir(), "names-")), "names.json");
    writeFileSync(names, JSON.stringify({ Alice: alice.address }));

    const result = await inspect([assetIdToUuid(a1), "--names", names], {
      RPC_URLS: `${proxy.url},${chain.url},${chain.url.replace("127.0.0.1", "localhost")}`,
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("serves chain 1, not 31337; it is skipped");
    expect(result.stdout).toMatch(/Latest: +all 2 endpoints report the same owner and status/);
    expect(result.stdout).toMatch(/Finalized: all 2 endpoints agree at block \d+/);
    expect(result.stdout).toContain(`Alice (${alice.address})`);
  }, 30_000);

  test("refuses a label that more than one license has", async () => {
    const first = await issue(alice, "TWIN");
    const second = await issue(bob, "TWIN");

    const result = await inspect(["TWIN"], { RPC_URL: chain.url });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('2 licenses have the label "TWIN"');
    expect(result.stderr).toContain(assetIdToUuid(first));
    expect(result.stderr).toContain(assetIdToUuid(second));
  }, 30_000);
});
