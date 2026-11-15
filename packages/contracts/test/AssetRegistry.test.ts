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
import { AssetStatus as Status, OperationType as OpType } from "../src/index.ts";

function newAssetId(): Hex {
  return `0x${crypto.randomUUID().replaceAll("-", "")}`;
}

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
