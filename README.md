# Software license registry

Course project for *Kryptowaluty i technologie blockchain*. A system for
issuing, transferring and redeeming software licenses, built on a public
blockchain testnet (Ethereum Sepolia).

The requirements are in [docs/wymagania-projektowe.md](docs/wymagania-projektowe.md)
(original: [PDF](docs/Wymagania%20projektowe%20Blockchain.pdf)).

## Domain

The digital asset is a **software license** (*licencja oprogramowania*). The
requirements' terms map onto it like this:

| Requirement | License |
| --- | --- |
| asset (`uuid`, `owner`) | one license, identified by its UUID and held by one user |
| `issue()` | the vendor (the Issuer) sells a license to a user |
| `transfer()` | the user passes the license on to someone else |
| `redeem()` | the user activates the license on a device; it can no longer be passed on |
| `ACTIVE` / `REDEEMED` | not yet activated / activated |

The contract and the code keep the requirements' generic names (`AssetRegistry`,
`issue`, `transfer`, `redeem`), so the tests below read the same as the
requirements; the license wording is in the app and this README.

## Status

- [x] Smart contract `AssetRegistry` with tests
- [x] Deploy script, deployed on Sepolia
- [x] Web app
- [x] Command-line inspector for independent checks

## Requirements

- [bun](https://bun.sh) 1.4 or newer. Nothing else: no Node, no separate
  Solidity toolchain.

## Setup

```sh
bun install
```

## Commands

Run from the repository root.

| Command | What it does |
| --- | --- |
| `bun run dev` | Start the web app |
| `bun run test` | Run all tests on a local simulated chain |
| `bun run acceptance` | Run only the T1-T14 tests, as a rehearsal |
| `bun run typecheck` | Type-check the TypeScript code |
| `bun run deploy` | Deploy a fresh, empty contract to the chain behind `RPC_URL` |
| `bun run inspect [uuid or label] [--names file.json]` | Read an asset straight from the chain through every endpoint, without the web app |
| `bun run account` | Create the deployer account in `.env` (if missing) and print its address |
| `bun run chain` | Start a local simulated chain on `http://127.0.0.1:8545` |
| `bun run compile` | Compile the contract and regenerate its typed interface |

## Running against Sepolia

1. Copy `.env.example` to `.env`.
2. Set `RPC_URL` to a Sepolia endpoint, for example the Alchemy URL
   `https://eth-sepolia.g.alchemy.com/v2/<your-key>`.
3. Run `bun run account`. It prints the deployer address.
4. Send Sepolia test ETH to that address from a faucet.
5. Run `bun run deploy`. The contract address is written to
   `packages/contracts/deployments/11155111.json`.
6. Run `bun run dev` and open the address it prints.
7. In the app, under **Accounts**:
   - Issuer: **Import key**, paste the `DEPLOYER_PRIVATE_KEY` value from `.env`
     and choose the Issuer's password,
   - Alice, Bob and Charlie: **Create key**, each with their own password,
   - click **Fund Alice, Bob & Charlie** (0.01 ETH each, sent one after another),
   - click **Save keys to file** and keep the file. Keys live only in this
     browser at this exact address (`http://localhost:5173`); **Load keys from
     file** brings them back in any other browser. Each key in the file stays
     locked by its own user's password.

Each key is stored encrypted with its user's password. After a reload all keys
are locked; the first time you sign as someone, the app asks for that user's
password and keeps the key in memory until the next reload or **Lock**.

Every deployment is a new, empty registry. Running `bun run deploy` again and
reloading the app is how the system is reset to a clean state. The users' keys
and balances stay; only the assets start over.

## Running locally, without a network

```sh
bun run chain                                   # terminal 1
RPC_URL=http://127.0.0.1:8545 \
DEPLOYER_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 \
  bun run deploy                                # terminal 2
RPC_URL=http://127.0.0.1:8545 bun run dev       # terminal 2
```

The key above is Hardhat's public test key and is only valid on the local
chain. In the app, click **Use the local test Issuer**, then **Create key** for
Alice, Bob and Charlie and **Fund** them.

## Layout

```
docs/                 project requirements
packages/contracts/   the smart contract, its tests, deploy and inspect scripts
apps/web/             the web app (Vite + React), no backend and no database
```

## How it works

`packages/contracts/contracts/AssetRegistry.sol` is the whole on-chain program.
It stores, per asset, an owner, a status (`ACTIVE` or `REDEEMED`) and a label,
plus the full history of operations.

| Operation | Who may call it | Effect |
| --- | --- | --- |
| `issue(assetId, to, label)` | the issuer (the account that deployed the contract) | creates an `ACTIVE` asset owned by `to` |
| `transfer(assetId, to)` | the current owner | `to` becomes the owner |
| `redeem(assetId)` | the current owner | status becomes `REDEEMED`, permanently |

Asset ids are UUIDs generated by the app. Users are blockchain accounts: a
transaction is signed with the user's private key, and the contract compares
the signer with the asset's owner.

The web app has no server of its own. It reads everything about assets from the
contract and keeps only convenience data in the browser's local storage: the
users' private keys, each encrypted with that user's own password, endpoint
settings and prepared transactions. The results
log lives only until the page is reloaded. It signs every transaction in the browser and sends only the
signed bytes.

### What our code does and what the network does

| Requirement | Our code | Ethereum Sepolia |
| --- | --- | --- |
| R1-R6 asset rules | the contract's checks | executes the contract |
| R7 authorization | contract compares signer and owner; each key stays in the browser, encrypted with its user's password | verifies every transaction's signature |
| R8 no replay | - | each account's transaction counter (nonce) |
| R9 history | the contract records every operation | stores it |
| R10 independent check | `bun run inspect`, or any block explorer | serves the same state to everyone |
| R11 replication | - | every node holds the state |
| R12 one endpoint down | the app switches to the next endpoint | other endpoints serve the same chain |
| R13 conflicting operations | - | one nonce can be used once; consensus picks one |
| R14 convergence | - | consensus and finality |

## Demonstration guide

### Before the grading starts

Nothing can be fixed during the slot, so check all of this beforehand:

- [ ] `bun run acceptance` passes (T1-T14 on a local chain).
- [ ] `bun run deploy` was run, so the registry is empty, and the app was reloaded.
- [ ] Two RPC endpoints from **different providers** are listed under **Endpoints**, both working.
- [ ] **Accounts** has keys for the Issuer, Alice, Bob and Charlie, and they are saved to a key file.
- [ ] Alice, Bob and Charlie have ETH (**Fund Alice, Bob & Charlie**).
- [ ] Plan to run T13 early: T14 needs about 15 minutes of waiting for finality.

The **Results** panel shows SUCCESS, REJECTED or FAILED for every operation. A
real operation takes about 15 seconds to be included.

### T1-T14

| Test | In the app | Expected result (PASS) |
| --- | --- | --- |
| T1 | **Licenses**: label `A1`, owner Alice, **Issue as Issuer**. | SUCCESS. The row shows the UUID, Alice, ACTIVE. |
| T2 | Paste the UUID into **Look up by UUID** (reads `ownerOf` directly), or open **Details**. | Alice is shown as the owner. |
| T3 | **Sign transfer & redeem as** Alice: choose "to Bob", **Transfer**. | SUCCESS. A1: Bob, ACTIVE. |
| T4 | Sign as Charlie: choose "to Charlie", **Transfer**. | REJECTED, `NotOwner`. A1 still Bob, ACTIVE. |
| T5 | Sign as Bob: **Redeem**. | SUCCESS. A1: Bob, REDEEMED. |
| T6 | Sign as Bob: **Redeem** again, then **Transfer** to Charlie. | Both REJECTED, `AssetNotActive`. A1 still Bob, REDEEMED. |
| T7 | Issue `A2` for Alice. **Accounts** → **Inspect key** on Alice shows where her key lives: only ciphertext, locked by Alice's password, which the Issuer does not know. Under **Prepared transactions**, prepare "Transfer A2 to Bob" with signer *Nobody* (**Build unsigned**), *Charlie* and *Alice* (**Sign only**); each shows the signer recovered from its bytes. Press **Send** on each. | Unsigned: REJECTED, "the transaction has no signature". Charlie: REJECTED, `NotOwner`. Alice: SUCCESS. A2 stays with Alice until Alice's succeeds, then Bob. |
| T8 | On the third item from T7, press **Resend**. | REJECTED, "this exact transaction was already included". A2 still Bob. |
| T9 | Issue `A3`, pass it Alice > Bob > Charlie, Charlie redeems. Open **Details**. | History: ISSUE, TRANSFER, TRANSFER, REDEEM in order, each with op id, from and to. A3: Charlie, REDEEMED. |
| T10 | Close the browser tab. Run `bun run inspect A3`, or open the contract on Etherscan. | `Owner: Charlie (0x…), status REDEEMED`. |
| T11 | Issue `A4`, transfer to Bob. Open **Details** of A4; `bun run inspect A4` shows the same in the terminal. | Every endpoint: Bob, ACTIVE. "All N endpoints report the same owner and status." |
| T12 | **Endpoints**: untick RPC 1. Sign as Bob, transfer `A4` to Charlie. Confirm with `bun run inspect A4` or Etherscan. | SUCCESS, "sent via RPC 2". A4: Charlie, ACTIVE. |
| T13 | Issue `A5` for Alice. Under **Prepared transactions**, sign "A5 to Bob" and "A5 to Charlie" as Alice before sending either; both are marked with the same nonce and default to different endpoints. Tick both, **Send 2 selected together**. | One SUCCESS. The other REJECTED: "Not included: a conflicting transaction from the same account was included instead", or refused by its endpoint. Both endpoints then show the same owner. |
| T14 | After T13, wait about 15 minutes. Open **Details** of `A5` (Finalized), and run `bun run inspect A5`. | The same block hash, owner (the T13 winner) and status on every endpoint at one finalized block: "All N endpoints report the same block hash, owner and status." |

The verification of a signature (T7) is done by the network itself: a
transaction whose signature is missing or invalid is not accepted, and the
contract's `transfer` then checks `owner == msg.sender`
(`_requireActiveOwnedBySender` in `AssetRegistry.sol`).

## Notes on tooling

Hardhat officially supports only Node. It is run on bun here, with two
adjustments:

- The Solidity compiler comes from the `solc` package and is referenced in
  `hardhat.config.ts`, because Hardhat's own compiler download fails on bun.
  `hardhat.config.ts` reads the version from the installed `solc` package, so
  changing it in `package.json` is enough.
- Tests use `bun test`, not `hardhat test`, which bun cannot run.
