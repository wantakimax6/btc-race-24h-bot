# BTC 24h Race Bot — cbBTC 1-minute trading bot

[![make.fun](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/wantakimax6/btc-race-24h-bot/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/wantakimax6/btc-race-24h-bot/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

A trading bot for the [make.fun bounty "Race a BTC trading bot live for 24 hours"](https://make.fun/bounty/btc-race-24h-20261130-0200) ($100 total, top 50 paid, entries close 30 November 2026 21:48 UTC). It trades Coinbase Wrapped BTC (cbBTC) against USDC, one 1-minute bar at a time, with $1,000 of paper money. Simulation only — no real money is traded.

## How it trades

Long only, one position at a time. The dev window is a sideways market: 1-minute returns are a near-random walk (lag-1 autocorrelation +0.05), the price drifts in a ~$58.3k–$60.9k band, and the money is in a few sharp ~1% hourly moves. Fast signals whipsaw in that chop — EMA crosses, Donchian breakouts and RSI/Bollinger mean reversion all lose money on the dev window in local backtests — so this bot waits for a move that has already proved itself and rides it with a trailing stop, and otherwise stays in cash.

- **Signal A (sustained rise)** — the close is at least 30 bps above the 60-bar EMA of closes. A 30 bps margin above a 1-hour EMA only happens once a rise is really under way, so chop and the opening leg of a slide never trigger it.
- **Signal B (dip recovery)** — the close is at least 150 bps below the highest high of the last 240 bars (4 hours) and at least 50 bps above the lowest low of the last 60 bars (1 hour): a deep dip that has started to bounce.
- **Size** — either signal buys with the whole cash balance. A 1% move is worth ~$10 against a ~$0.40 round-trip cost, so full size is worth it when the signal is this selective.
- **Exit** — a trailing stop 100 bps below the highest close since entry. Because the peak starts at the entry, this is also a 100 bps stop loss when the price never rises.
- **Probe (guardrail insurance)** — if no trade has happened by bar 1260 (3 hours left) and the close is above the 60-bar EMA, it buys 25% of cash with the same trailing stop, so a quiet window still clears the race's minimum of 1 trade. It never fired on the dev window.

Every order caps slippage at 100 bps past the close it was decided on. All math is deterministic float64 on the bars themselves — no clock, no environment, no randomness — so the two graded executions reproduce the same orders byte for byte.

## Results on the published dev window

Graded locally with the kit's own grader (`node cli/makefun.mjs grade-local --kit . --bot . --driver process`) on the frozen 24-hour dev window (1,440 bars). The headline trade: bought the snapback at ~$58,800 after the −1.9% slide, rode it to the ~$60,860 peak, and trailed out at ~$60,170 just before the final −1.5% crash.

| Metric | Value |
| --- | --- |
| Net PnL | **+$23.28** (passes the dev gate: above $0) |
| Trades | 2 |
| Max drawdown | 1.18% (guardrail: ≤ 25%) |
| Determinism | two runs reproduce byte-for-byte |

Neighbouring parameters (EMA 45–90, trailing stop 80–120 bps, rise margin 30–40 bps) all make +$11 to +$23 on the same window, so the result is not a knife-edge fit; and the bot sat out the whole first half of the window rather than trading the chop.

## Run it

The bot speaks `agent-fun/bars-replay/v1` on stdin/stdout (see the kit's `sdk/makefun-bars.ts`, vendored byte-identical under `vendor/`). Grade it with the kit:

```sh
node cli/makefun.mjs grade-local --kit /path/to/kit --bot . --driver process
```

## Files

- `main.ts` — the bot (Node 22, TypeScript with erasable syntax only)
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim, byte-identical copy
- `LICENSE` — MIT
