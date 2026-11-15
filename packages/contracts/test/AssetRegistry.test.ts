import { beforeEach, describe, expect, test } from "bun:test";
import { network } from "hardhat";
import {
  type Address,
  type Hex,
  encodeFunctionData,
  getAddress,
  parseEther,
  serializeTransaction,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const Status = { NONE: 0, ACTIVE: 1, REDEEMED: 2 } as const;
const OpType = { ISSUE: 0, TRANSFER: 1, REDEEM: 2 } as const;

/** A random UUID as the 16-byte hex value the contract uses for asset ids. */
function newAssetId(): Hex {
  return `0x${crypto.randomUUID().replaceAll("-", "")}`;
}

/**
 * A fresh simulated chain with the registry deployed. Alice, Bob and Charlie
 * are local accounts: their private keys live in this process, and their
 * transactions are signed here, as they will be in the real app.
 */
async function setup() {
  const { viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const testClient = await viem.getTestClient();
  const [issuerWallet] = await viem.getWalletClients();
  if (!issuerWallet) throw new Error("no issuer account");

  const registry = await viem.deployContract("AssetRegistry");

  const makeUser = async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    await testClient.setBalance({ address: account.address, value: parseEther("1") });
    const wallet = await viem.getWalletClient(account.address, { account });
    return { account, address: account.address, wallet };
  };
  const alice = await makeUser();
  const bob = await makeUser();
  const charlie = await makeUser();

  type User = typeof alice;

  const issue = async (to: Address, label = "test asset") => {
    const id = newAssetId();
    await registry.write.issue([id, to, label]);
    return id;
  };
  const transfer = (user: User, id: Hex, to: Address) =>
    registry.write.transfer([id, to], { account: user.account });
  const redeem = (user: User, id: Hex) => registry.write.redeem([id], { account: user.account });

  const expectState = async (id: Hex, owner: Address, status: number) => {
    const asset = await registry.read.getAsset([id]);
    expect(getAddress(asset.owner)).toBe(getAddress(owner));
    expect(asset.status).toBe(status);
    expect(getAddress(await registry.read.ownerOf([id]))).toBe(getAddress(owner));
    expect(await registry.read.statusOf([id])).toBe(status);
  };

  /** Sign a transfer without sending it. Returns the raw signed transaction. */
  const signTransfer = async (
    user: User,
    id: Hex,
    to: Address,
    { nonce, gas }: { nonce?: number; gas?: bigint } = {},
  ) => {
    const request = await user.wallet.prepareTransactionRequest({
      account: user.account,
      to: registry.address,
      data: encodeFunctionData({ abi: registry.abi, functionName: "transfer", args: [id, to] }),
      ...(nonce === undefined ? {} : { nonce }),
      // An explicit gas limit skips gas estimation, which refuses to sign a
      // transaction that is going to revert.
      ...(gas === undefined ? {} : { gas }),
    });
    return { request, raw: await user.wallet.signTransaction(request) };
  };

  return {
    registry,
    publicClient,
    issuerWallet,
    alice,
    bob,
    charlie,
    issue,
    transfer,
    redeem,
    expectState,
    signTransfer,
  };
}

let ctx: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => {
  ctx = await setup();
});

describe("level 3.0", () => {
  test("R1/T1: issue creates an ACTIVE asset owned by the given user", async () => {
    const { registry, alice, issue, expectState } = ctx;
    const a1 = await issue(alice.address, "A1");

    await expectState(a1, alice.address, Status.ACTIVE);
    expect((await registry.read.getAsset([a1])).label).toBe("A1");
  });

  test("R1: only the issuer can issue", async () => {
    const { registry, alice } = ctx;
    const id = newAssetId();

    await expect(
      registry.write.issue([id, alice.address, "x"], { account: alice.account }),
    ).rejects.toThrow(/NotIssuer/);
    expect(await registry.read.statusOf([id])).toBe(Status.NONE);
  });

  test("R1: an asset id cannot be issued twice", async () => {
    const { registry, alice, bob, issue, expectState } = ctx;
    const a1 = await issue(alice.address);

    await expect(registry.write.issue([a1, bob.address, "again"])).rejects.toThrow(
      /AssetAlreadyExists/,
    );
    await expectState(a1, alice.address, Status.ACTIVE);
  });

  test("R1: an asset cannot be issued to the zero address", async () => {
    const { registry } = ctx;
    await expect(registry.write.issue([newAssetId(), zeroAddress, "x"])).rejects.toThrow(
      /InvalidRecipient/,
    );
  });

  test("R2/T2: owner of an existing asset is read unambiguously", async () => {
    const { registry, alice, issue } = ctx;
    const a1 = await issue(alice.address);

    expect(getAddress(await registry.read.ownerOf([a1]))).toBe(alice.address);
  });

  test("R2: reading an unknown asset fails instead of returning an owner", async () => {
    const { registry } = ctx;
    const unknown = newAssetId();

    await expect(registry.read.ownerOf([unknown])).rejects.toThrow(/AssetNotFound/);
    await expect(registry.read.getAsset([unknown])).rejects.toThrow(/AssetNotFound/);
    expect(await registry.read.statusOf([unknown])).toBe(Status.NONE);
  });

  test("R3/T3: owner transfers; recipient becomes the only owner, status stays ACTIVE", async () => {
    const { alice, bob, issue, transfer, expectState } = ctx;
    const a1 = await issue(alice.address);

    await transfer(alice, a1, bob.address);

    await expectState(a1, bob.address, Status.ACTIVE);
  });

  test("R3: the previous owner loses the right to transfer", async () => {
    const { alice, bob, charlie, issue, transfer, expectState } = ctx;
    const a1 = await issue(alice.address);
    await transfer(alice, a1, bob.address);

    await expect(transfer(alice, a1, charlie.address)).rejects.toThrow(/NotOwner/);
    await expectState(a1, bob.address, Status.ACTIVE);
  });

  test("R4/T4: transfer by a non-owner is rejected and changes nothing", async () => {
    const { alice, bob, charlie, issue, transfer, expectState } = ctx;
    const a1 = await issue(alice.address);
    await transfer(alice, a1, bob.address);

    await expect(transfer(charlie, a1, charlie.address)).rejects.toThrow(/NotOwner/);
    await expectState(a1, bob.address, Status.ACTIVE);
  });

  test("R4: not even the issuer can move someone else's asset", async () => {
    const { registry, alice, bob, issue, expectState } = ctx;
    const a1 = await issue(alice.address);

    await expect(registry.write.transfer([a1, bob.address])).rejects.toThrow(/NotOwner/);
    await expect(registry.write.redeem([a1])).rejects.toThrow(/NotOwner/);
    await expectState(a1, alice.address, Status.ACTIVE);
  });

  test("R3: transfer to the zero address is rejected", async () => {
    const { alice, issue, transfer, expectState } = ctx;
    const a1 = await issue(alice.address);

    await expect(transfer(alice, a1, zeroAddress)).rejects.toThrow(/InvalidRecipient/);
    await expectState(a1, alice.address, Status.ACTIVE);
  });

  test("R5/T5: owner redeems; status becomes REDEEMED and owner is kept", async () => {
    const { alice, bob, issue, transfer, redeem, expectState } = ctx;
    const a1 = await issue(alice.address);
    await transfer(alice, a1, bob.address);

    await redeem(bob, a1);

    await expectState(a1, bob.address, Status.REDEEMED);
  });

  test("R5: redeem by a non-owner is rejected", async () => {
    const { alice, charlie, issue, redeem, expectState } = ctx;
    const a1 = await issue(alice.address);

    await expect(redeem(charlie, a1)).rejects.toThrow(/NotOwner/);
    await expectState(a1, alice.address, Status.ACTIVE);
  });

  test("R6/T6: a REDEEMED asset cannot be redeemed or transferred again", async () => {
    const { alice, bob, charlie, issue, transfer, redeem, expectState } = ctx;
    const a1 = await issue(alice.address);
    await transfer(alice, a1, bob.address);
    await redeem(bob, a1);

    await expect(redeem(bob, a1)).rejects.toThrow(/AssetNotActive/);
    await expectState(a1, bob.address, Status.REDEEMED);

    await expect(transfer(bob, a1, charlie.address)).rejects.toThrow(/AssetNotActive/);
    await expectState(a1, bob.address, Status.REDEEMED);
  });
});

describe("level 3.5", () => {
  test("R7/T7: a transfer with no signature is rejected by the chain", async () => {
    const { publicClient, alice, bob, issue, signTransfer, expectState } = ctx;
    const a2 = await issue(alice.address);
    const { request } = await signTransfer(alice, a2, bob.address);

    // The same transaction Alice would send, serialized without a signature.
    const unsigned = serializeTransaction({
      chainId: request.chainId,
      type: "eip1559",
      to: request.to,
      data: request.data,
      nonce: request.nonce,
      gas: request.gas,
      maxFeePerGas: request.maxFeePerGas,
      maxPriorityFeePerGas: request.maxPriorityFeePerGas,
    });

    await expect(publicClient.sendRawTransaction({ serializedTransaction: unsigned })).rejects.toThrow();
    await expectState(a2, alice.address, Status.ACTIVE);
  });

  test("R7/T7: a transfer signed by another user is rejected", async () => {
    const { registry, publicClient, alice, bob, charlie, issue, signTransfer, expectState } = ctx;
    const a2 = await issue(alice.address);

    // Charlie signs "transfer A2 to Bob" with his own key.
    const { raw } = await signTransfer(charlie, a2, bob.address, { gas: 200_000n });

    // The signature is valid, so the chain includes the transaction; the
    // contract reverts it because the signer is not the owner.
    await expect(publicClient.sendRawTransaction({ serializedTransaction: raw })).rejects.toThrow(
      /NotOwner/,
    );
    expect(await publicClient.getTransactionCount({ address: charlie.address })).toBe(1);
    expect((await registry.read.getHistory([a2])).length).toBe(1);
    await expectState(a2, alice.address, Status.ACTIVE);
  });

  test("R7/T7: a transfer signed by the owner succeeds", async () => {
    const { publicClient, alice, bob, issue, signTransfer, expectState } = ctx;
    const a2 = await issue(alice.address);

    const { raw } = await signTransfer(alice, a2, bob.address);
    const hash = await publicClient.sendRawTransaction({ serializedTransaction: raw });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });

    expect(receipt.status).toBe("success");
    await expectState(a2, bob.address, Status.ACTIVE);
  });

  test("R8/T8: resending the exact same signed operation is rejected", async () => {
    const { registry, publicClient, alice, bob, issue, signTransfer, expectState } = ctx;
    const a2 = await issue(alice.address);
    const { raw } = await signTransfer(alice, a2, bob.address);

    const hash = await publicClient.sendRawTransaction({ serializedTransaction: raw });
    await publicClient.waitForTransactionReceipt({ hash });
    const historyLength = (await registry.read.getHistory([a2])).length;

    await expect(publicClient.sendRawTransaction({ serializedTransaction: raw })).rejects.toThrow();

    expect((await registry.read.getHistory([a2])).length).toBe(historyLength);
    await expectState(a2, bob.address, Status.ACTIVE);
  });

  test("R8: a replay stays rejected even after the asset returns to the signer", async () => {
    const { publicClient, alice, bob, issue, transfer, signTransfer, expectState } = ctx;
    const a2 = await issue(alice.address);
    const { raw } = await signTransfer(alice, a2, bob.address);
    const hash = await publicClient.sendRawTransaction({ serializedTransaction: raw });
    await publicClient.waitForTransactionReceipt({ hash });

    // Bob gives it back, so "Alice transfers A2 to Bob" would be valid again
    // if the old authorization could be reused.
    await transfer(bob, a2, alice.address);

    await expect(publicClient.sendRawTransaction({ serializedTransaction: raw })).rejects.toThrow();
    await expectState(a2, alice.address, Status.ACTIVE);
  });
});

describe("level 4.0", () => {
  test("R9/T9: history lists every operation in order with all required fields", async () => {
    const { registry, alice, bob, charlie, issue, transfer, redeem, expectState } = ctx;
    const a3 = await issue(alice.address);
    await transfer(alice, a3, bob.address);
    await transfer(bob, a3, charlie.address);
    await redeem(charlie, a3);

    const history = await registry.read.getHistory([a3]);
    const summary = history.map((op) => ({
      opType: op.opType,
      assetId: op.assetId,
      from: getAddress(op.from),
      to: getAddress(op.to),
    }));

    expect(summary).toEqual([
      { opType: OpType.ISSUE, assetId: a3, from: zeroAddress, to: alice.address },
      { opType: OpType.TRANSFER, assetId: a3, from: alice.address, to: bob.address },
      { opType: OpType.TRANSFER, assetId: a3, from: bob.address, to: charlie.address },
      { opType: OpType.REDEEM, assetId: a3, from: charlie.address, to: zeroAddress },
    ]);
    expect(history.every((op) => op.timestamp > 0n)).toBe(true);
    await expectState(a3, charlie.address, Status.REDEEMED);
  });

  test("R9: operation ids are unique across assets and rejected operations leave no entry", async () => {
    const { registry, alice, bob, charlie, issue, transfer } = ctx;
    const first = await issue(alice.address);
    const second = await issue(bob.address);
    await transfer(alice, first, bob.address);
    await expect(transfer(charlie, second, charlie.address)).rejects.toThrow(/NotOwner/);
    await transfer(bob, second, charlie.address);

    const opIds = [
      ...(await registry.read.getHistory([first])),
      ...(await registry.read.getHistory([second])),
    ].map((op) => op.opId);

    expect(opIds.toSorted()).toEqual([1n, 2n, 3n, 4n]);
    expect(await registry.read.operationCount()).toBe(4n);
  });

  test("R9: every operation is also emitted as an event", async () => {
    const { registry, alice, bob, issue, transfer, redeem } = ctx;
    const a3 = await issue(alice.address, "A3");
    await transfer(alice, a3, bob.address);
    await redeem(bob, a3);

    const issued = await registry.getEvents.Issued({ assetId: a3 }, { fromBlock: 0n });
    const transferred = await registry.getEvents.Transferred({ assetId: a3 }, { fromBlock: 0n });
    const redeemed = await registry.getEvents.Redeemed({ assetId: a3 }, { fromBlock: 0n });

    expect(issued.map((e) => e.args.opId)).toEqual([1n]);
    expect(transferred.map((e) => e.args.opId)).toEqual([2n]);
    expect(redeemed.map((e) => e.args.opId)).toEqual([3n]);
    expect(issued[0]?.args.label).toBe("A3");
  });

  test("R9: an unknown asset has an empty history", async () => {
    const { registry } = ctx;
    expect(await registry.read.getHistory([newAssetId()])).toEqual([]);
  });
});

describe("level 5.0", () => {
  test("R13/T13: of two conflicting signed transfers, exactly one becomes state", async () => {
    const { registry, publicClient, alice, bob, charlie, issue, signTransfer } = ctx;
    const a5 = await issue(alice.address);

    // Both are prepared before either is sent, from the same starting state
    // and with the same account nonce, so the chain can accept only one.
    const nonce = await publicClient.getTransactionCount({ address: alice.address });
    const toBob = await signTransfer(alice, a5, bob.address, { nonce });
    const toCharlie = await signTransfer(alice, a5, charlie.address, { nonce });

    const results = await Promise.allSettled([
      publicClient.sendRawTransaction({ serializedTransaction: toBob.raw }),
      publicClient.sendRawTransaction({ serializedTransaction: toCharlie.raw }),
    ]);
    const accepted = results.filter((r) => r.status === "fulfilled");
    expect(accepted.length).toBe(1);
    for (const r of accepted) await publicClient.waitForTransactionReceipt({ hash: r.value });

    const owner = getAddress(await registry.read.ownerOf([a5]));
    const winner = results[0].status === "fulfilled" ? bob.address : charlie.address;
    expect(owner).toBe(winner);

    const history = await registry.read.getHistory([a5]);
    expect(history.map((op) => op.opType)).toEqual([OpType.ISSUE, OpType.TRANSFER]);
    expect(await registry.read.statusOf([a5])).toBe(Status.ACTIVE);
  });

  test("R13: conflicting transfers with different nonces still yield one owner", async () => {
    const { registry, publicClient, alice, bob, charlie, issue, signTransfer, expectState } = ctx;
    const a5 = await issue(alice.address);
    const nonce = await publicClient.getTransactionCount({ address: alice.address });
    const toBob = await signTransfer(alice, a5, bob.address, { nonce });

    const firstHash = await publicClient.sendRawTransaction({ serializedTransaction: toBob.raw });
    await publicClient.waitForTransactionReceipt({ hash: firstHash });

    // The second transfer is validly signed and has a fresh nonce, so the
    // chain includes it. The contract is what rejects it.
    const toCharlie = await signTransfer(alice, a5, charlie.address, {
      nonce: nonce + 1,
      gas: 200_000n,
    });
    await expect(
      publicClient.sendRawTransaction({ serializedTransaction: toCharlie.raw }),
    ).rejects.toThrow(/NotOwner/);

    expect(await publicClient.getTransactionCount({ address: alice.address })).toBe(nonce + 2);
    expect((await registry.read.getHistory([a5])).length).toBe(2);
    await expectState(a5, bob.address, Status.ACTIVE);
  });
});

describe("listing", () => {
  test("all assets are listed in issue order with their current state", async () => {
    const { registry, alice, bob, charlie, issue, transfer, redeem } = ctx;
    const first = await issue(alice.address, "first");
    const second = await issue(bob.address, "second");
    await transfer(alice, first, charlie.address);
    await redeem(bob, second);

    const [ids, assets] = await registry.read.getAllAssets();

    expect(ids).toEqual([first, second]);
    expect(assets.map((a) => [getAddress(a.owner), a.status, a.label])).toEqual([
      [charlie.address, Status.ACTIVE, "first"],
      [bob.address, Status.REDEEMED, "second"],
    ]);
    expect(await registry.read.assetCount()).toBe(2n);
  });

  test("a rejected issue adds nothing to the list", async () => {
    const { registry, alice, issue } = ctx;
    const first = await issue(alice.address);
    await expect(registry.write.issue([first, alice.address, "again"])).rejects.toThrow(
      /AssetAlreadyExists/,
    );

    expect((await registry.read.getAllAssets())[0]).toEqual([first]);
  });
});

describe("deployment", () => {
  test("the deployer is the issuer and the registry starts empty", async () => {
    const { registry, issuerWallet } = ctx;
    expect(getAddress(await registry.read.issuer())).toBe(getAddress(issuerWallet.account.address));
    expect(await registry.read.operationCount()).toBe(0n);
    expect(await registry.read.getAllAssets()).toEqual([[], []]);
  });
});

describe("exported ABI", () => {
  test("src/abi.ts matches the compiled contract", async () => {
    const { assetRegistryAbi } = await import("../src/index.ts");
    const artifact = await import("../artifacts/contracts/AssetRegistry.sol/AssetRegistry.json");
    expect(assetRegistryAbi as unknown).toEqual(artifact.abi);
  });
});
