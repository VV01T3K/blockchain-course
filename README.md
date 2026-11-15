# Digital asset management system

Course project for *Kryptowaluty i technologie blockchain*. A system for
issuing, transferring and redeeming unique digital assets, built on a public
blockchain testnet (Ethereum Sepolia).

The requirements are in [docs/wymagania-projektowe.md](docs/wymagania-projektowe.md)
(original: [PDF](docs/Wymagania%20projektowe%20Blockchain.pdf)).

## Status

- [x] Smart contract `AssetRegistry` with tests
- [x] Deploy script (tested on the local simulated chain)
- [ ] Deployment to Sepolia
- [ ] Web app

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
| `bun run compile` | Compile the contract |
| `bun run test` | Compile, then run the contract tests on a simulated chain |
| `bun run typecheck` | Type-check the TypeScript code |
| `bun run chain` | Start a local simulated chain on `http://127.0.0.1:8545` |
| `bun run account` | Create the deployer account in `.env` (if missing) and print its address |
| `bun run deploy` | Deploy a fresh, empty contract to the chain behind `RPC_URL` |

## Deploying

1. Copy `.env.example` to `.env`.
2. Set `RPC_URL` to a Sepolia endpoint, for example the Alchemy URL
   `https://eth-sepolia.g.alchemy.com/v2/<your-key>`.
3. Run `bun run account`. It prints the deployer address.
4. Send Sepolia test ETH to that address from a faucet.
5. Run `bun run deploy`. The contract address is written to
   `packages/contracts/deployments/<chainId>.json`.

Every deployment is a new, empty registry. Deploying again is how the system is
reset to a clean state before a demonstration.

## Layout

```
docs/                 project requirements
packages/contracts/   the smart contract, its tests and Hardhat config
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

Asset ids are UUIDs chosen by the caller. Users are blockchain accounts: a
transaction is signed with the user's private key, and the contract compares
the signer with the asset's owner.

## Notes on tooling

Hardhat officially supports only Node. It is run on bun here, with two
adjustments:

- The Solidity compiler comes from the `solc` package and is referenced in
  `hardhat.config.ts`, because Hardhat's own compiler download fails on bun.
  The `solc` version in `package.json` and the version in `hardhat.config.ts`
  must be changed together.
- Tests use `bun test`, not `hardhat test`, which bun cannot run.
