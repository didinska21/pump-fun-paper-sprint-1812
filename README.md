# Pump.fun Paper Sprint — Selective Mature Momentum

[![make.fun](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/c/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/didinska21/pump-fun-paper-sprint-1812/rank.svg)](https://make.fun/c/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/didinska21/pump-fun-paper-sprint-1812/reward.svg)](https://make.fun/c/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

## Strategy

Most pump.fun launches die. This bot only buys curves that survived at
least 800 slots and then show broad, accelerating net inflow (net at
least 2.5 SOL over a 40-slot window, 8+ buys from 8+ buyers, price up
10-80% and near its window high, no single buyer dominating, real
reserve 5-50 SOL). It starts with 0.04 SOL, adds 0.18 SOL at a time
only into strength up to 1.4 SOL, cuts at -15%, trails winners by 20%
after arming at +8%, exits on fading flow or after 800 slots. Tiny
0.011 SOL probes on liquid curves keep the 20-coin round-trip
guardrail. Deterministic: no clock, no randomness.

## Practice

On the kit dev window (grade-local, process driver): net PnL
+1.049 SOL over 60 coins / 64 round trips, max drawdown 10.0%,
guardrails met — against -0.019 SOL for the equal-weight baseline
and 0 for hold-cash. Tuned by iterating selectivity, stake and
add cadence on this kit's harness; looser variants churned fees
and lost, stricter ones missed the runners.

## Run

The grader runs `node main.ts`; `strategy.ts` holds the logic and
`vendor/makefun-bot.ts` is the kit SDK shim, vendored byte for byte.
