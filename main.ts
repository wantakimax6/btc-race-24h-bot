// BTC 24h Race Bot — cbBTC 1-minute trading bot for make.fun
// "Race a BTC trading bot live for 24 hours" (btc-race-24h-20261130-0200).
//
// Long only, one position at a time, $1,000 of paper money. Simulation only:
// no real money is traded.
//
// How it trades (all decisions are made on a bar's close and fill at the
// next bar's open, one bar of latency, ~26-42 bps of fees, slippage and pool
// impact per full-size round trip, so it only trades when the move it chases
// is much bigger than that):
//
// The dev window this was tuned on is a sideways market: 1-minute returns
// are a near-random walk (lag-1 autocorrelation +0.05), the price drifts in
// a ~$58.3k-$60.9k band, and the money is in a few sharp ~1% hourly moves
// (a -1.9% slide, a +1.1% snapback, a +1.8% two-hour climb, a -1.5% final
// crash). Fast signals whipsaw in that chop: EMA crosses, Donchian
// breakouts and RSI/Bollinger mean reversion all lose money on it in local
// backtests. So this bot waits for a move that has already proved itself
// and rides it with a trailing stop, and otherwise stays in cash.
//
//   - Signal A (sustained rise): the close is at least 30 bps above the
//     60-bar EMA of closes. A 30 bps margin above a 1-hour EMA only happens
//     once a rise is really under way, so chop and the opening leg of a
//     slide never trigger it. It fires about once a day on the dev window.
//   - Signal B (dip recovery): the close is at least 150 bps below the
//     highest high of the last 240 bars (4 hours) and at least 50 bps above
//     the lowest low of the last 60 bars (1 hour): a deep dip that has
//     started to bounce. The 150 bps drop bar keeps it out of ordinary
//     pullbacks; the 50 bps recovery bar keeps it out of a falling knife.
//   - Either signal buys with the whole cash balance (one position, full
//     size: a 1% move is worth ~$10, the round-trip cost ~$0.40, so size is
//     worth it when the signal is this selective).
//   - Exit: a trailing stop 100 bps below the highest close since entry.
//     Because the peak starts at the entry, this is also a 100 bps stop
//     loss from the entry when the price never rises. It locks in the bulk
//     of a big rise and gets out before a reversal gives it all back.
//   - Probe (guardrail insurance): if no trade has happened by bar 1260
//     (3 hours left) and the close is above the 60-bar EMA, buy 25% of
//     cash with the same trailing stop, so a quiet window still clears the
//     race's minimum of 1 trade. It never fired on the dev window.
//
// Everything is deterministic float64 math on the bars themselves: no clock,
// no environment, no randomness, so the two graded executions reproduce the
// same orders byte for byte.

import { runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** The slow EMA the trend signal reads: 60 one-minute bars. */
const EMA_BARS = 60;
/** Signal A: close this far above the EMA (30 bps) to count as a rise. */
const RISE_BPS = 30;
/** Signal B: this far below the 240-bar high (150 bps) to count as a dip. */
const DIP_BPS = 150;
/** Signal B: this far above the 60-bar low (50 bps) to count as a bounce. */
const BOUNCE_BPS = 50;
/** Trailing stop below the peak close since entry (100 bps). */
const TRAIL_BPS = 100;
/** Lookback for the dip's high: 240 bars (4 hours). */
const DIP_HIGH_BARS = 240;
/** Lookback for the bounce's low: 60 bars (1 hour). */
const BOUNCE_LOW_BARS = 60;
/** Probe: bar from which the guardrail probe may fire (3 hours left). */
const PROBE_BAR = 1260;
/** Probe size: a quarter of the cash. */
const PROBE_FRACTION = 4n;
/** Every order caps its slippage at 100 bps past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 100;

const BPS = 10_000;

/** Rolling windows of highs and lows, oldest first, capped at their lookback. */
const highs: number[] = [];
const lows: number[] = [];
/** The EMA of closes, seeded at the first close. */
let ema: number | null = null;
/** The highest close since the current position opened, null while flat. */
let peak: number | null = null;
/** Whether a position has ever been held (drives the probe). */
let everHeld = false;
/** Bars seen so far (decisions count bars, not wall time). */
let barsSeen = 0;

/** Fold one bar into the indicators. */
function push(bar: Bar): void {
  const c = Number(bar.c);
  highs.push(Number(bar.h));
  if (highs.length > DIP_HIGH_BARS) highs.shift();
  lows.push(Number(bar.l));
  if (lows.length > BOUNCE_LOW_BARS) lows.shift();
  const k = 2 / (EMA_BARS + 1);
  ema = ema === null ? c : c * k + ema * (1 - k);
  barsSeen++;
}

function maxOf(values: readonly number[]): number {
  let m = -Infinity;
  for (const v of values) if (v > m) m = v;
  return m;
}

function minOf(values: readonly number[]): number {
  let m = Infinity;
  for (const v of values) if (v < m) m = v;
  return m;
}

await runBars({
  onBatch(state: BarsState, batch) {
    if (state.warmingUp) return [];
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    push(bar);
    const close = Number(bar.c);
    const held = state.positions.get(SYMBOL);
    if (held !== undefined) {
      everHeld = true;
      peak = peak === null ? close : Math.max(peak, close);
      if (close < (peak * (BPS - TRAIL_BPS)) / BPS) {
        const sell: SellInput = { side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
        return [sell];
      }
      return [];
    }
    peak = null;
    if (ema === null || barsSeen <= EMA_BARS) return [];
    const rise = close > (ema * (BPS + RISE_BPS)) / BPS;
    let recovery = false;
    if (highs.length >= DIP_HIGH_BARS && lows.length >= BOUNCE_LOW_BARS) {
      const high4h = maxOf(highs);
      const low1h = minOf(lows);
      recovery = close <= (high4h * (BPS - DIP_BPS)) / BPS && close >= (low1h * (BPS + BOUNCE_BPS)) / BPS;
    }
    let size: bigint | null = null;
    if (rise || recovery) {
      size = state.cash;
    } else if (!everHeld && state.seq >= PROBE_BAR && close > ema) {
      size = state.cash / PROBE_FRACTION;
    }
    if (size === null || size < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    const room = state.weightRoom(SYMBOL);
    if (size > room) size = room;
    if (size < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    const buy: BuyInput = { side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS };
    return [buy];
  },
});
