# Ink Duets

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

To replace the contracts while options are still open, move the old address to `OLD_DESK_ADDRESS` in `.env` before deploying. The server then hedges and pays out both until you remove it. It can look after one replaced contract at a time, of the version before this one.

## Check it

```sh
pnpm test && pnpm typecheck && pnpm test:contracts
pnpm build && CHROME=/path/to/chromium pnpm rehearse
pnpm run fetch && pnpm backtest BTC
```

## How prices decide who wins

- The final price is the last one the feed published at or before the end. Every bet remembers the feed's phase when it began, so a change of feed contract never gives anyone a choice between two prices (`contracts/src/PriceRounds.sol`).
- A bet between two people starts at the first price published at least 30 seconds after the second person joins, and runs its full length from there. With no price within 75 minutes, both get their money back.
- A refund always needs proof that no usable price exists. When a bet ran to its end, it is possible from one day after that. From 30 days after the end, a round the feed refuses to show counts as never published.
- Options on stocks and gold end only between 15:00 and 20:00 UTC, Monday to Friday. Single stocks are not sold across the weeks in which companies report results. `server/src/calendar.ts` holds the holidays and has to be extended before 2028.

## Known limits of the contracts

- Only list Chainlink's standard proxies for its OCR feeds, never SVR proxies. Feeds that refuse single rounds in the middle of a phase, or use up all their gas when they refuse, could leave a bet that nobody closed for 30 days with two outcomes or with none.
- The same is true if nine feed contracts in a row were replaced and eight of them never answered.
- An offer to close an option early names the option by its number. If the network rewrote its last blocks and two purchases swapped places, it could pay the wrong one. Offers last 30 seconds and count against `maxDailyBuyBackLoss`, so keep that limit small.

## Before real money

- An outside audit and legal advice.
- Separate keys: `OPERATOR_KEY` pays network fees, `QUOTER_KEY` signs prices, `HEDGE_KEY` holds the Nado account, and `OWNER_ADDRESS` (a multisig) controls the contracts. On the test network the last two default to the operator.
- Leave `ALLOW_UNHEDGED` unset, so sales stop when hedging fails.
- Run the server behind a proxy, with `TRUST_PROXY=1` so that visitors are limited one by one.
- `RPC_URL` is private to the server. Browsers get `PUBLIC_RPC_URL`.
- Pass Chainlink's sequencer uptime feed to both contracts, and set each market's sale age just above how often its feed updates.
- Real price feeds for every market. Only BTC, ETH and LINK use Chainlink here; the server writes the rest itself, and the prices for every bet between people, which is only acceptable for testing.
- Moving money between the contract and the hedge account is manual.
