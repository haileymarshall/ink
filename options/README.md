# Options on Ink

Simple up-or-down options on crypto, stocks and gold (12 markets), on the Ink test network. Fake money only: the contracts have not been audited.

- `contracts/` sells options, holds the reserve and pays out. Every option's full payout is set aside when it is sold.
- `server/` signs prices, hedges what was sold on Nado and settles options when they end.
- `web/` is the site.
- `engine/` holds the pricing maths and the replay over past Nado prices.

## Run it

```sh
pnpm install
pnpm wallet          # makes a test wallet in .env and prints its address
# send that address some Ink Sepolia ETH from a faucet
pnpm run deploy      # prints DESK_ADDRESS, add it to .env
pnpm add-markets     # adds the other ten markets
pnpm fund-hedge      # deposits test dollars on Nado's test exchange
pnpm build && pnpm start
```

Then open http://localhost:8787.

## Check it

```sh
pnpm test && pnpm typecheck && pnpm test:contracts
pnpm run fetch && pnpm backtest BTC
```

## Before real money

- An outside audit and legal advice.
- Separate keys for the owner, the price signer and the hedge account. The test version uses one key for all three.
- Remove `ALLOW_UNHEDGED`, so sales stop when hedging fails.
- Real price feeds for every market. Only BTC, ETH and LINK use Chainlink here; the server writes the other nine itself, which is only acceptable for testing.
- Moving money between the contract and the hedge account is manual.
