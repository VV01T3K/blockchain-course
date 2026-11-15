import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type Hex, keccak256, parseGwei } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { assetRegistryAbi } from "@blockchain-course/contracts";
import { encodeFunctionData } from "viem";
import {
  type Endpoint,
  type Operation,
  type PreparedTransaction,
  type Registry,
  assetIdToUuid,
  clientFor,
  compareEndpoints,
  executeOperation,
  listAssets,
  newAssetId,
  readAsset,
  readHistory,
  readIssuer,
  sendPrepared,
  signOperation,
  unsignedOperation,
  uuidToAssetId,
  withFailover,
} from "../src/lib/chain.ts";
import { startLocalChain } from "./localChain.ts";

let chain: Awaited<ReturnType<typeof startLocalChain>>;
let registry: Registry;
let rpc1: Endpoint;
let rpc2: Endpoint;
let alice: PrivateKeyAccount;
let bob: PrivateKeyAccount;
let charlie: PrivateKeyAccount;

beforeAll(async () => {
  chain = await startLocalChain();
  rpc1 = chain.endpoint("rpc1");
  rpc2 = chain.endpoint("rpc2");
  alice = await chain.newUser();
  bob = await chain.newUser();
  charlie = await chain.newUser();
});
afterAll(() => chain.stop());
beforeEach(async () => {
  registry = await chain.deploy();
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

    const views = await compareEndpoints(registry, [rpc1, rpc2], a4);

    expect(views.map((v) => v.endpoint.id)).toEqual(["rpc1", "rpc2"]);
    for (const view of views) {
      if ("error" in view.latest) throw new Error(view.latest.error);
      expect(view.latest.asset).toMatchObject({ owner: bob.address, status: "ACTIVE" });
      expect(view.latest.blockNumber).toBeGreaterThan(0n);
    }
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

    const views = await compareEndpoints(registry, [chain.deadEndpoint(), rpc2], a4);

    expect("error" in views[0]!.latest).toBe(true);
    expect("error" in views[1]!.latest).toBe(false);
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
      const pending = Promise.all([
        sendPrepared(registry, [rpc1], toBob),
        (async () => {
          await Bun.sleep(300);
          return sendPrepared(registry, [rpc2], competing);
        })(),
      ]);
      await Bun.sleep(900);
      await chain.admin.mine({ blocks: 1 });
      const [first, second] = await pending;

      expect(first).toMatchObject({ outcome: "REJECTED", stage: "not-included" });
      expect(second).toMatchObject({ outcome: "SUCCESS" });
    } finally {
      await chain.admin.setAutomine(true);
    }
    expect(await state(a5)).toEqual([charlie.address, "ACTIVE"]);
  });
});
