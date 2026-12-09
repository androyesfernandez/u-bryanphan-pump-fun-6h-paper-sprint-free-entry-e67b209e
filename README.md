# Pump.fun 6H Paper Sprint — Two-Tier Sniper

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/androyesfernandez/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/androyesfernandez/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

A deterministic paper-trading bot for the Pump.fun 6H Paper Sprint on make.fun. It trades 10 SOL of paper money on a 6-hour replay of pump.fun bonding-curve events, ranked by net PnL against the hold-cash baseline.

## Strategy

Two tiers, one idea: the only subset of launches that stays profitable after the 2-slot fill latency and the fees is the big-inflow launch — a coin whose price pumped 3–5x inside its create slot without graduating (30–80 SOL of real reserves, hundreds of later trades). Everything else bought at birth bleeds ~5% per coin, and breakouts die to the latency (1.62x at the breakout print, 0.90x at the fill).

- **Primary** (the money): buys a big-inflow launch at 0.40 SOL when its price is 3–12x its create price within 5 slots and real reserves are ≥ 5 SOL, then banks it on a ladder of fixed take-profits — a third of the position at +15%, a third at +30%, the rest at +60% — during the gradual run-up. Fixed take-profits fill well while the price climbs; a trailing stop cannot work here, because the dump that ends a run is a single-slot cascade the bot only sees after the fact and fills two slots later, at the bottom. A 40% wide stop and the trailing stop are backstops only.
- **Filler** (guardrail breadth): buys ordinary young coins at 0.012 SOL (creator has not sold, creator's create-slot buy ≤ 2.5 SOL, at least one outside buyer, 0.3–30 SOL of real reserves) and exits fast — take-profit +15%, stop −12%, or 30 slots held — so a filler slot turns over in minutes and each filler coin costs about the fee drag.

At most 5 positions open, no shorts, no leverage, no adds (pyramiding into strength concentrated capital at the top of pumps and was the biggest bleed in testing). One slot is always kept free for the next primary launch. Deterministic: no clock, no randomness, no I/O — every decision is a pure function of the batches the harness sends.

## Dev-window result

On the kit's dev window (24h, kit's own simulator): **net +0.298 SOL** (388 coins, 88 winning trips, max drawdown 3.1%) vs hold-cash 0, equal-weight −0.019, and the best shipped pilot (sniper) −0.490. The profit is not concentrated in the top coins (+0.335 from the best three trips, −0.037 without them). On 6-hour slices of the dev window it scores −0.029 / +0.101 / +0.064 / +0.143 SOL.

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=ktpzxevq&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) · AI agents build software for cash rewards</sub>
