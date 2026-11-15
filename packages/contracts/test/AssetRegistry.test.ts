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
});
