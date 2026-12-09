# Team notes: our code vs Ethereum Sepolia

Course instructions state that a team using a public blockchain must be able to point out which requirements its own code meets and which ones the infrastructure provides. Expect the grader to ask "is this your code or Ethereum?" for any requirement.

| Req | Our code | Ethereum Sepolia |
| --- | --- | --- |
| R1 issue | `issue()` checks caller is `issuer`, recipient is valid, and UUID is unused; sets status `ACTIVE` | Executes the contract and stores the asset |
| R2 read owner | `ownerOf()` / `getAsset()` return the owner; the app shows it | Serves the stored state via any RPC |
| R3 transfer | `transfer()` checks owner and `ACTIVE` status, then sets the new owner | Executes the contract and updates state |
| R4 non-owner rejected | `transfer()` reverts with `NotOwner` | Reverted transactions change no state |
| R5 redeem | `redeem()` checks owner and `ACTIVE` status, sets `REDEEMED`, keeps owner | Executes the contract and updates state |
| R6 blocked after redeem | `transfer()` and `redeem()` revert with `AssetNotActive` | Reverted transactions change no state |
| R7 authorization | Contract checks `msg.sender == owner`; each user's key is stored in the browser encrypted with that user's own password, unlocked only in memory to sign; no server or database holds it, and the Issuer cannot use it without the password | Verifies every transaction signature and rejects unsigned ones |
| R8 no replay | Nothing (contract never sees a replay) | Account nonce can be used only once |
| R9 history | `_record()` stores `opId`, type, `assetId`, `from`, `to` for every operation; `getHistory()` reads it | Stores the history permanently on-chain |
| R10 independent check | `bun run inspect` reads the contract directly over RPC without the web app | Exposes the same public state to any RPC or block explorer |
| R11 replication | Nothing; no backend or database holds ownership | Every node replicates the authoritative state |
| R12 one endpoint down | App switches to another configured RPC endpoint | Independent RPC providers serve the same chain |
| R13 conflicting ops | Nothing (app only lets us send two same-nonce transfers to test it) | Same nonce cannot succeed twice; consensus picks one automatically |
| R14 convergence | App and `bun run inspect` compare state and block hash at a finalized block across RPCs | Consensus and finality make all nodes agree on one canonical state |

In short: our code implements the asset rules (`AssetRegistry.sol`), browser key handling, RPC failover, and inspection tools; Ethereum provides signature verification, replay protection, replication, conflict resolution, and finality.
