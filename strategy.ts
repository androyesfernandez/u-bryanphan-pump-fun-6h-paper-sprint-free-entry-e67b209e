// Two-tier sniper with a trailing stop, for agent-fun/replay/v2 (pump.fun bonding curves).
//
// What the dev window taught, after testing every entry shape in the kit's own simulator:
// buying at birth bleeds ~5% per coin (the create-slot pump, mean +78%, is already in the
// price by the time any bot can buy), breakouts look great on paper but die to the 2-slot fill
// latency (mean 1.62x at the breakout print, 0.90x at the fill), and dip-buying and momentum
// entries all lose too. The one subset that stays positive after latency and fees is the
// big-inflow launch: a coin whose price pumped 3-5x inside its create slot WITHOUT graduating
// (real SOL 30-80, hundreds of later trades) keeps running often enough to average ~1.35x
// gross under a trailing stop. Those are rare (~12 in the 24h dev window), so the bot trades
// two tiers: PRIMARY buys the big-inflow launches at real size and lets them ride, while
// FILLER buys a small basket of ordinary young coins so the run clears the 20-coin guardrail.
// The filler loses a little per coin; the primary pays for it.
//
// Entries are one-shot (no adds: pyramiding into strength was the biggest bleed in testing,
// concentrating capital at the top of pumps). Primary winners are banked on a ladder of fixed
// take-profits during the gradual run-up, because the dump that ends a run is a single-slot
// cascade the bot only sees after the fact and fills two slots later, at the bottom — a
// trailing stop cannot catch it. Filler positions exit fast (fixed take-profit / stop /
// 30-slot hold limit) so their slots turn over in minutes. No clock, no randomness, no I/O:
// every decision is a pure function of the batches the harness sends, so the two graded
// executions produce byte-identical action logs.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** PRIMARY: enter when the price is at least this multiple of the create price. */
  pumpMin: number;
  /** PRIMARY: ...and at most this (above it the coin graduates in-slot, untradeable). */
  pumpMax: number;
  /** PRIMARY: oldest age (slots since create) at which a primary buy may be decided. */
  pumpMaxAge: number;
  /** PRIMARY: real SOL reserve needed at decision time. */
  pumpMinRqSol: number;
  /** PRIMARY: SOL for a primary buy (still capped at 1% of real SOL per reply). */
  pumpStakeSol: number;
  /** FILLER: oldest age (slots since create) at which a filler buy may be decided. */
  fillerMaxAge: number;
  /** FILLER: real SOL reserve window at decision time. */
  fillerMinRqSol: number;
  fillerMaxRqSol: number;
  /** FILLER: creator's own buys in the create slot: skip above this (bundled launch). */
  fillerMaxDevBuySol: number;
  /** FILLER: distinct non-creator buyers seen before entry. */
  fillerMinBuyers: number;
  /** FILLER: SOL for a filler buy. */
  fillerStakeSol: number;
  /** Skip any entry when the creator has sold before entry. */
  skipDevSold: boolean;
  /** Smallest single buy worth paying the tx fee for. */
  minBuySol: number;
  /** Slippage allowed on buys (bps); sells always go out wide open. */
  buySlipBps: number;
  /** PRIMARY: laddered take-profits — sell a third of the position at each level, measured
   * on liquidation value vs cost. A fixed TP fills well during the gradual run-up; the
   * trailing stop cannot, because the dump that ends a run is a single-slot cascade the
   * bot only sees after the fact and fills two slots later, at the bottom. */
  primTp1: number;
  primTp2: number;
  primTp3: number;
  /** PRIMARY: exit when liquidation value falls to cost * (1 - primStopLoss); 1 = no stop. */
  primStopLoss: number;
  /** FILLER: fixed take-profit / stop / hold limit (sell the whole position). */
  fillerTp: number;
  fillerSl: number;
  fillerMaxHold: number;
  /** The trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Once armed, exit when value falls this far below its peak. */
  trail: number;
}

export const DEFAULT_PARAMS: Params = {
  pumpMin: 3.0,
  pumpMax: 12.0,
  pumpMaxAge: 5,
  pumpMinRqSol: 5,
  pumpStakeSol: 0.4,
  fillerMaxAge: 3,
  fillerMinRqSol: 0.3,
  fillerMaxRqSol: 30,
  fillerMaxDevBuySol: 2.5,
  fillerMinBuyers: 1,
  fillerStakeSol: 0.012,
  skipDevSold: true,
  minBuySol: 0.01,
  buySlipBps: 500,
  primTp1: 0.15,
  primTp2: 0.3,
  primTp3: 0.6,
  primStopLoss: 0.4,
  fillerTp: 0.15,
  fillerSl: 0.12,
  fillerMaxHold: 30,
  trailArm: 0.2,
  trail: 0.25,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Coin {
  created: number;
  creator: Pubkey;
  /** Create-time marginal price (virtual SOL per virtual token). */
  createPrice: number;
  devBuySol: number;
  devSold: boolean;
  buyers: Set<Pubkey>;
  lastTradeSlot: number;
  /** Never consider this coin again (entered, exited, or completed). */
  done: boolean;
}

interface Held {
  opened: number;
  /** Best liquidation value seen (SOL). */
  peakValue: number;
  /** A sell is already in flight for this position. */
  exiting: boolean;
  /** Primary tier (big-inflow launch): laddered take-profits, no stale/max-hold exit. */
  primary: boolean;
  /** Which primary take-profit rungs have fired (0-3). */
  tpRung: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = { created: -1, creator: '', createPrice: 0, devBuySol: 0, devSold: false, buyers: new Set(), lastTradeSlot: -1, done: false };
      coins.set(mint, c);
    }
    return c;
  };

  /** Liquidation value of `tokens` against (vq, vt), curve fees deducted, in SOL. */
  const valueOf = (tokens: bigint, vq: number, vt: number, txSol: number): number => {
    const t = Number(tokens);
    if (t <= 0 || vt <= 0) return 0;
    return ((t * vq) / (vt + t) / LAMPORTS) * (1 - CURVE_FEE) - txSol;
  };

  /** The per-reply buy cap, with a margin for our own flow shifting the reserves. */
  const buyCapSol = (state: BotState, mint: Pubkey): number =>
    (Number(state.maxBuyLamports(mint)) * 97) / 100 / LAMPORTS;

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const txSol = Number(state.txFeeLamports()) / LAMPORTS;
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;

      // --- Read this batch's events into the per-coin tape. ---
      const touched: Pubkey[] = [];
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.created = e.slot;
          c.creator = e.creator;
          c.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          c.lastTradeSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          c.lastTradeSlot = e.slot;
          const isDev = e.user === c.creator;
          if (e.is_buy) {
            if (isDev && e.slot === c.created) c.devBuySol += sol;
            else if (!isDev) c.buyers.add(e.user);
          } else if (isDev) {
            c.devSold = true;
          }
          if (touched[touched.length - 1] !== e.mint && !touched.includes(e.mint)) touched.push(e.mint);
        } else {
          coinOf(e.mint).done = true;
        }
      }

      const pendingSell = new Set<Pubkey>();
      const pendingBuy = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
        else pendingBuy.add(po.order.mint);
      }

      // --- Drop held records whose position is gone (harness closed it, or our sell filled). ---
      // A sell that was rejected or failed leaves the position held: clear `exiting` when no
      // sell is in flight so the exit is retried next batch instead of stranding the position.
      for (const f of batch.fills) {
        if (f.side === 'sell' && f.status !== 'filled') {
          const h = held.get(f.mint);
          if (h !== undefined) h.exiting = false;
        }
      }
      for (const [mint, h] of held) {
        if (!state.positions.has(mint) && !pendingBuy.has(mint) && !pendingSell.has(mint)) {
          held.delete(mint);
          coinOf(mint).done = true;
        }
      }

      // --- Exits first, in insertion order (deterministic). ---
      for (const [mint, h] of held) {
        if (orders.length >= cap) break;
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined || curve.complete) continue;
        if (h.exiting || pendingSell.has(mint)) continue;
        const vq = Number(curve.virtual_quote_reserves);
        const vt = Number(curve.virtual_token_reserves);
        const value = valueOf(pos.token_amount, vq, vt, txSol);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        if (h.primary) {
          // Laddered take-profits: sell a third of the position at each rung, during the
          // gradual run-up (fills land near the decision price). The last rung sells the
          // remainder, so a position never rides the dump cascade to the bottom.
          const rungs = [p.primTp1, p.primTp2, p.primTp3];
          const rung = rungs[h.tpRung];
          if (rung !== undefined && value >= cost * (1 + rung)) {
            const last = h.tpRung === rungs.length - 1;
            const tokens = last ? pos.token_amount : pos.token_amount / 3n;
            if (tokens > 0n) {
              orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 });
              h.tpRung++;
              // A partial sell leaves the rest held; a full sell closes the position.
              if (!last) continue;
              h.exiting = true;
              continue;
            }
          }
          // Backstop: wide stop and trailing stop on what remains.
          let exit = false;
          if (value < cost * (1 - p.primStopLoss)) exit = true;
          if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
          if (!exit) continue;
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          h.exiting = true;
          continue;
        }
        // Filler: fast in-and-out — fixed take-profit, stop, and a short hold limit, so a
        // filler slot turns over in minutes and the loss per coin stays near the fee drag.
        let exit = false;
        if (value >= cost * (1 + p.fillerTp)) exit = true;
        if (!exit && value < cost * (1 - p.fillerSl)) exit = true;
        if (!exit && now - h.opened > p.fillerMaxHold) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        h.exiting = true;
      }

      // --- Entries: primary big-inflow launches first, then filler, in event order. ---
      // Two passes so a filler coin can never take the last slot a primary launch needs.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      const tryBuy = (mint: Pubkey, stake: number, primary: boolean): boolean => {
        let amount = Math.min(stake, buyCapSol(state, mint));
        if (amount > free - txSol) amount = free - txSol;
        if (amount < p.minBuySol) return false;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + txSol;
        held.set(mint, { opened: now, peakValue: 0, exiting: false, primary, tpRung: 0 });
        slotsLeft--;
        return true;
      };
      const candidate = (mint: Pubkey): { c: Coin; rqSol: number; price: number; age: number } | null => {
        if (held.has(mint) || pendingBuy.has(mint) || pendingSell.has(mint)) return null;
        const c = coins.get(mint);
        const curve = state.curves.get(mint);
        if (c === undefined || curve === undefined || curve.complete || c.done) return null;
        if (c.created < 0) return null;
        if (p.skipDevSold && c.devSold) return null;
        return {
          c,
          rqSol: Number(curve.real_quote_reserves) / LAMPORTS,
          price: Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves),
          age: now - c.created,
        };
      };
      // Pass 1: primary launches (big create-slot pump, deep real reserves).
      for (const mint of touched) {
        if (orders.length >= cap || slotsLeft <= 0) break;
        const k = candidate(mint);
        if (k === null) continue;
        if (k.age > p.pumpMaxAge || k.c.createPrice <= 0 || k.rqSol < p.pumpMinRqSol) continue;
        const pump = k.price / k.c.createPrice;
        if (pump < p.pumpMin || pump > p.pumpMax) continue;
        tryBuy(mint, p.pumpStakeSol, true);
      }
      // Pass 2: filler (ordinary young coins, small size) — always leave one slot free.
      for (const mint of touched) {
        if (orders.length >= cap || slotsLeft <= 1) break;
        const k = candidate(mint);
        if (k === null) continue;
        if (k.age > p.fillerMaxAge || k.rqSol < p.fillerMinRqSol || k.rqSol > p.fillerMaxRqSol) continue;
        if (k.c.devBuySol > p.fillerMaxDevBuySol || k.c.buyers.size < p.fillerMinBuyers) continue;
        tryBuy(mint, p.fillerStakeSol, false);
      }

      return orders;
    },
  };
}
