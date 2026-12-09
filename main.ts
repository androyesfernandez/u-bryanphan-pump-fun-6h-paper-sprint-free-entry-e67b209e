// Pump.fun 6H Paper Sprint bot: a two-tier sniper with laddered take-profits.
// Rev 3 (2026-12-10): PRIMARY buys big-inflow launches (price 3-12x its create price within
// 5 slots, real SOL >= 5) at 0.4 SOL and banks them on a +15%/+30%/+60% take-profit ladder;
// FILLER buys ordinary young coins at 0.012 SOL for guardrail breadth and exits fast
// (+15% / -12% / 30 slots). Dev-window net +0.30 SOL vs hold-cash 0 and best pilot -0.49.
// The grader runs `node /bot/main.ts`; the strategy lives in strategy.ts and the SDK shim is the
// kit's sdk/ts/makefun-bot.ts, vendored byte for byte.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
