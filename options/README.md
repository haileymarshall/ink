# Options on Ink

Simple up-or-down options on crypto, stocks and gold (18 markets), on the Ink test network. Fake money only: the contracts have not been audited.

- `contracts/` sells options, buys them back early, holds the reserve and pays out (`OptionsDesk`), and holds the stakes of bets between two people (`Challenges`). Every option's full payout is set aside when it is sold.
- `server/` signs prices, hedges what was sold on Nado, and settles options and bets when they end.
- `web/` is the site.
- `engine/` holds the pricing maths and the replay over past Nado prices.
- `e2e/` plays the whole app in real browsers on a private copy of the network.

## Run it

```sh
pnpm install
pnpm wallet          # makes a test wallet in .env and prints its address
# send that address some Ink Sepolia ETH from a faucet
pnpm run deploy      # prints DESK_ADDRESS and CHALLENGES_ADDRESS, add both to .env
pnpm fund-hedge      # deposits test dollars on Nado's test exchange
pnpm build && pnpm start
```

Then open http://localhost:8787.

To replace the contracts while options are still open, move the old address to `OLD_DESK_ADDRESS` in `.env` before deploying. The server then hedges and pays out both until you remove it.

## Check it

```sh
pnpm test && pnpm typecheck && pnpm test:contracts
pnpm build && CHROME=/path/to/chromium pnpm rehearse
pnpm run fetch && pnpm backtest BTC
```

## Before real money

- An outside audit and legal advice.
- Separate keys for the owner, the price signer and the hedge account. The test version uses one key for all three.
- Remove `ALLOW_UNHEDGED`, so sales stop when hedging fails.
- Real price feeds for every market. Only BTC, ETH and LINK use Chainlink here; the server writes the rest itself, and the prices for every bet between people, which is only acceptable for testing.
- Moving money between the contract and the hedge account is manual.
