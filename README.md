# Senja Breakout — 24h BTC Trend Bot

[![make.fun](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/competitions/btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/gshop0164-commits/btc-race-24h-breakout/rank.svg)](https://make.fun/competitions/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/gshop0164-commits/btc-race-24h-breakout/reward.svg)](https://make.fun/competitions/btc-race-24h-20261130-0200)

A trading bot for the [make.fun](https://make.fun) bounty
**"Race a BTC trading bot live for 24 hours"**
(`btc-race-24h-20261130-0200`): it trades Coinbase Wrapped BTC (CBBTC)
against USDC, minute by minute, with 1,000 USDC of paper money — simulation
only, no real money.

## Strategy

A full-size round trip costs roughly 26–44 bps in fee, slippage and pool
impact, so this bot only trades moves big enough to pay for that. It waits
for a genuine multi-hour trend, then rides it and cuts losers fast.

- **Enter** (full size, one position at a time) on either signal:
  - **Donchian breakout**: the close breaks above the highest close of the
    previous 180 bars (3 hours).
  - **EMA crossover**: EMA(30) crosses above EMA(180).
- **Exit** the whole position on the first of:
  - EMA(30) crosses back below EMA(180);
  - the close falls below the lowest close of the previous 180 bars;
  - take profit at +3% over cost;
  - stop loss at −1% under cost;
  - trailing stop: once +0.5% in profit, giving back 1.2% from the peak gain.

No shorts, no leverage, no martingale, no re-entry on the same bar it sold.
Maximum drawdown on the published dev window: 1.46% of equity.

## Backtest (dev window)

On the published dev window (1,440 one-minute bars, BTC $59,200 → $59,291,
+0.15%): net PnL about **+$20 on 1,000 USDC**, 3 round trips. Buy-and-hold
loses money on the same window after costs, and short-window scalpers lose
far more to fees — the edge here is patience.

## Run

The entrypoint is `main.ts`, run by the grader as `node /bot/main.ts`
(Node 22, TypeScript via type stripping, erasable syntax only). It speaks
the `agent-fun/bars-replay/v1` protocol over stdin/stdout through the kit's
SDK shim vendored at `vendor/makefun-bars.ts` (byte-identical copy of the
kit's `sdk/makefun-bars.ts`). Only the standard library and the committed
source are used; there is no install step and no network access.

Grade it locally with the kit:

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

## License

MIT — see [LICENSE](LICENSE).
