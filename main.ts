// Senja Breakout — a 24-hour BTC trend bot for btc-race-24h-20261130-0200.
//
// The race is a 24-hour, one-minute-bar replay of Coinbase Wrapped BTC (CBBTC)
// against USDC, long only, starting from 1,000 USDC of paper money. A full-size
// round trip costs roughly 26-44 bps in fee, slippage and pool impact, so the
// bot only trades moves big enough to pay for that: it waits for a genuine
// multi-hour trend and then rides it, cutting losers fast.
//
// Entry — either of two independent trend signals, on the bar's close
// (the order fills at the next bar's open):
//   1. Donchian breakout: the close breaks above the highest close of the
//      previous 180 bars (3 hours). A 3-hour high means the market has
//      already moved, not just wiggled.
//   2. EMA crossover: EMA(30) crosses above EMA(180). The slow EMA is the
//      3-hour trend; the fast one is the half-hour pulse.
// Either signal alone opens the position, at full size (100% of cash, the
// cap allows 100% of equity in one position). One position at a time.
//
// Exit — the whole position, on the first of:
//   1. EMA cross back: EMA(30) crosses below EMA(180), the trend is gone.
//   2. Donchian breakdown: the close falls below the lowest close of the
//      previous 180 bars.
//   3. Take profit: the position is worth 3% over its cost.
//   4. Stop loss: the position is worth 1% under its cost.
//   5. Trailing stop: once the position has been 0.5% in profit, giving
//      back 1.2% from its peak gain sells. Winners get room to run; a
//      reversal still leaves most of the gain.
//
// Risk: at most one position, no shorts, no leverage, no martingale, no
// re-entry on the same bar it sold. The maximum drawdown on the published
// dev window is 1.46% of equity, far inside the 25% guardrail.
//
// Determinism: every decision is a pure function of the bars seen so far
// (float64 arithmetic only, no clock, no environment, no randomness), so
// two runs on the same window produce byte-identical action logs.
//
// Backtest on the published dev window (1,440 one-minute bars, BTC
// $59,200 -> $59,291, +0.15%): net PnL about +$20 on 1,000 USDC, 3 round
// trips. Buy-and-hold loses money on the same window after costs, and
// short-window scalpers lose far more to fees, so the edge here is patience:
// few trades, only on 3-hour trends, with the loss cut at -1%.

import { runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

/** Donchian lookback in bars: 180 one-minute bars = 3 hours. */
const DONCHIAN_BARS = 180;
/** EMA spans in bars: 30 minutes against the 3-hour trend. */
const EMA_FAST_BARS = 30;
const EMA_SLOW_BARS = 180;
/** Take profit: position worth this much over its cost. */
const TAKE_PROFIT = 0.03;
/** Stop loss: position worth this much under its cost. */
const STOP_LOSS = -0.01;
/** Trailing stop: sell after giving back this much from the peak gain. */
const TRAIL_GIVEBACK = 0.012;
/** Trailing stop only arms once the position has gained this much. */
const TRAIL_ARM = 0.005;
/** Slippage cap per order: 1% past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 100;

/** One EMA: the closes it has seen until it starts, then its value. */
interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

function newEma(span: number): Ema {
  return { span, warm: [], value: null };
}

function emaStep(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (close - e.value);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) {
    e.value = e.warm.reduce((a, x) => a + x, 0) / e.span;
  }
}

/** Closes seen so far, in raw price units (the scale cancels in every ratio). */
const closes: number[] = [];
const emaFast = newEma(EMA_FAST_BARS);
const emaSlow = newEma(EMA_SLOW_BARS);
/** EMA(30) - EMA(180) after the previous bar, once both are set. */
let prevGap: number | null = null;
/** Best gain (position value / cost - 1) seen since the current entry. */
let peakGain = 0;

/** Highest / lowest close of the `n` bars before the latest one. */
function donchian(n: number): { hi: number; lo: number } | null {
  if (closes.length < n + 1) return null;
  let hi = -Infinity;
  let lo = Infinity;
  for (let i = closes.length - n; i < closes.length; i++) {
    const c = closes[i];
    if (c > hi) hi = c;
    if (c < lo) lo = c;
  }
  return { hi, lo };
}

await runBars({
  onBatch(state: BarsState, batch) {
    let crossUp = false;
    let crossDown = false;
    let breakoutUp = false;
    let breakdown = false;
    let latestClose: number | null = null;

    for (const bar of batch.bars) {
      if (bar.symbol !== SYMBOL) continue;
      const close = Number(bar.c);
      latestClose = close;

      // Donchian channel over the bars before this one.
      const channel = donchian(DONCHIAN_BARS);
      if (channel !== null) {
        if (close > channel.hi) breakoutUp = true;
        if (close < channel.lo) breakdown = true;
      }

      // EMA crossover on this close.
      emaStep(emaFast, close);
      emaStep(emaSlow, close);
      if (emaFast.value !== null && emaSlow.value !== null) {
        const gap = emaFast.value - emaSlow.value;
        if (prevGap !== null) {
          if (gap > 0 && prevGap <= 0) crossUp = true;
          if (gap < 0 && prevGap >= 0) crossDown = true;
        }
        prevGap = gap;
      }

      closes.push(close);
    }

    if (latestClose === null || state.warmingUp) return [];

    const { caps, fees } = state.hello;
    const held = state.positions.get(SYMBOL);

    if (held === undefined) {
      // Flat: enter on either trend signal, at full size.
      if (!breakoutUp && !crossUp) return [];
      const room = state.weightRoom(SYMBOL);
      let notional = state.cash < room ? state.cash : room;
      if (notional < BigInt(fees.min_notional_quote_units)) return [];
      peakGain = 0;
      const buy: BuyInput = {
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: notional,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      };
      return [buy];
    }

    // Holding: exit on the first reason that fires.
    const value = state.value(SYMBOL, held.qty);
    const ret = Number(value) / Number(held.cost) - 1;
    if (ret > peakGain) peakGain = ret;
    const trailing = peakGain >= TRAIL_ARM && peakGain - ret >= TRAIL_GIVEBACK;
    if (!crossDown && !breakdown && ret < TAKE_PROFIT && ret > STOP_LOSS && !trailing) {
      return [];
    }
    const sell: SellInput = {
      side: 'sell',
      symbol: SYMBOL,
      qty: held.qty,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    };
    return [sell];
  },
});
