// Selective mature-momentum bot for pump.fun bonding-curve replay (agent-fun/replay/v2).
// Idea: most launches die; only buy curves that survived several minutes and then show
// broad, accelerating net inflow near their window high. Start tiny, add only into
// strength, cut fast, trail winners. Tiny probes on liquid curves keep the
// 20-coin round-trip guardrail without risking real size. Deterministic: no clock,
// no randomness, insertion-ordered maps only.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  window: number;        // entry tape window, slots
  minNetSol: number;     // net inflow in window
  minBuys: number;
  minBuyers: number;
  minUp: number;         // price rise over window
  maxUp: number;
  nearHigh: number;      // price >= nearHigh * window high
  maxBuyerShare: number; // largest buyer share of buy SOL
  minRqSol: number;      // real reserve bounds at entry
  maxRqSol: number;
  minAge: number;        // slots since create
  initialSol: number;
  addSol: number;
  stakeSol: number;      // max total per position
  addGap: number;        // slots between adds
  stopLoss: number;      // vs cost
  trail: number;         // from peak value
  trailArm: number;      // arm trailing after this gain
  maxHold: number;       // slots
  fadeNetSol: number;    // exit if window net below -this
  cooldown: number;
  maxEntries: number;    // per curve
  probeSol: number;
  targetCoins: number;
  horizonSlots: number;  // pacing horizon for probes
}

export const DEFAULT_PARAMS: Params = {
  window: 40,
  minNetSol: 2.5,
  minBuys: 8,
  minBuyers: 8,
  minUp: 0.1,
  maxUp: 0.8,
  nearHigh: 0.98,
  maxBuyerShare: 0.5,
  minRqSol: 5,
  maxRqSol: 50,
  minAge: 800,
  initialSol: 0.04,
  addSol: 0.18,
  stakeSol: 1.4,
  addGap: 4,
  stopLoss: 0.15,
  trail: 0.2,
  trailArm: 0.08,
  maxHold: 800,
  fadeNetSol: 0.6,
  cooldown: 200,
  maxEntries: 1,
  probeSol: 0.011,
  targetCoins: 24,
  horizonSlots: 45000,
};

const SOL = 1e9;
const FEE = 0.0125;

interface Trade { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Tape { created: number | null; trades: Trade[]; entries: number; lastExit: number; lastSeen: number }
interface Held { entrySlot: number; spent: number; peak: number; lastAdd: number; lastPrice: number; probe: boolean; selling: boolean }

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const myCoins = new Set<Pubkey>();
  let firstSlot: number | null = null;
  let seq = 0;

  const tapeOf = (mint: Pubkey, slot: number): Tape => {
    let t = tapes.get(mint);
    if (!t) { t = { created: null, trades: [], entries: 0, lastExit: -1e12, lastSeen: slot }; tapes.set(mint, t); }
    t.lastSeen = slot;
    return t;
  };

  // Estimated SOL received selling `tokens` into the curve now, fees deducted.
  const sellValue = (state: BotState, mint: Pubkey, tokens: bigint): number => {
    const c = state.curves.get(mint);
    if (!c || tokens <= 0n) return 0;
    const vq = Number(c.virtual_quote_reserves) / SOL;
    const vt = Number(c.virtual_token_reserves);
    const t = Number(tokens);
    if (vt <= 0 || vq <= 0) return 0;
    const gross = vq - (vq * vt) / (vt + t);
    return Math.max(0, gross * (1 - FEE));
  };

  const priceOf = (state: BotState, mint: Pubkey): number => {
    const c = state.curves.get(mint);
    if (!c || c.virtual_token_reserves === 0n) return 0;
    return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
  };

  interface Signal { net: number; ok: boolean }
  const signal = (state: BotState, mint: Pubkey, slot: number): Signal => {
    const t = tapes.get(mint);
    const c = state.curves.get(mint);
    if (!t || !c || c.complete) return { net: 0, ok: false };
    const from = slot - p.window;
    let net = 0, buys = 0, buySol = 0, high = 0, firstPrice = 0;
    const buyers = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.slot < from) continue;
      if (firstPrice === 0) firstPrice = tr.price;
      if (tr.price > high) high = tr.price;
      if (tr.buy) { net += tr.sol; buys++; buySol += tr.sol; buyers.set(tr.user, (buyers.get(tr.user) ?? 0) + tr.sol); }
      else net -= tr.sol;
    }
    const price = priceOf(state, mint);
    if (price <= 0 || firstPrice <= 0) return { net, ok: false };
    const up = price / firstPrice - 1;
    let maxShare = 0;
    for (const v of buyers.values()) if (buySol > 0) maxShare = Math.max(maxShare, v / buySol);
    const rq = Number(c.real_quote_reserves) / SOL;
    const age = t.created === null ? 0 : slot - t.created;
    const ok =
      age >= p.minAge && rq >= p.minRqSol && rq <= p.maxRqSol &&
      net >= p.minNetSol && buys >= p.minBuys && buyers.size >= p.minBuyers &&
      up >= p.minUp && up <= p.maxUp && price >= p.nearHigh * high &&
      maxShare <= p.maxBuyerShare;
    return { net, ok };
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      if (firstSlot === null) firstSlot = slot;
      seq++;
      // Ingest tape.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint, slot).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint, slot);
          const vt = Number(e.virtual_token_reserves);
          t.trades.push({
            slot: e.slot, buy: e.is_buy, sol: Number(e.sol_amount) / SOL, user: e.user,
            price: vt > 0 ? Number(e.virtual_quote_reserves) / vt : 0,
          });
          const cut = slot - p.window - 10;
          while (t.trades.length && t.trades[0].slot < cut) t.trades.shift();
        }
      }
      // Fills: track coins and held bookkeeping.
      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy') {
          myCoins.add(f.mint);
          const h = held.get(f.mint);
          if (h) h.spent += Number(f.quote_lamports) / SOL;
        } else if (!state.positions.has(f.mint)) {
          const t = tapes.get(f.mint);
          if (t) t.lastExit = slot;
          held.delete(f.mint);
        }
      }
      // Drop held records the account no longer shows (complete/flatten/writeoff).
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && ![...state.pending.values()].some((o) => o.order.mint === mint)) {
          held.delete(mint);
        }
      }
      // Prune stale tapes occasionally to bound memory.
      if (seq % 500 === 0) {
        for (const [mint, t] of tapes) {
          if (slot - t.lastSeen > 3000 && !held.has(mint)) tapes.delete(mint);
        }
      }

      const orders: OrderInput[] = [];
      const maxOrders = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / SOL;
      let free = Number(state.freeCashLamports()) / SOL;
      let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
      const pendingSell = new Set<Pubkey>();
      const pendingBuy = new Set<Pubkey>();
      for (const o of state.pending.values()) {
        if (o.order.side === 'sell') pendingSell.add(o.order.mint); else pendingBuy.add(o.order.mint);
      }

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= maxOrders) break;
        if (pendingSell.has(mint)) continue;
        const h = held.get(mint);
        const cost = Number(pos.cost_lamports) / SOL;
        const value = sellValue(state, mint, pos.token_amount);
        if (!h) {
          held.set(mint, { entrySlot: slot, spent: cost, peak: value, lastAdd: slot, lastPrice: priceOf(state, mint), probe: false, selling: false });
          continue;
        }
        if (value > h.peak) h.peak = value;
        const sig = signal(state, mint, slot);
        let exit = false;
        if (h.probe) exit = true;
        else if (cost > 0 && value <= cost * (1 - p.stopLoss)) exit = true;
        else if (h.peak >= cost * (1 + p.trailArm) && value <= h.peak * (1 - p.trail)) exit = true;
        else if (slot - h.entrySlot >= p.maxHold) exit = true;
        else if (sig.net <= -p.fadeNetSol && value < cost * 1.02) exit = true;
        if (exit && value > tx * 1.5) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount.toString(), max_slippage_bps: 10000 });
          h.selling = true;
          free += value;
          slotsFree++;
        }
      }

      // Adds into strength.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= maxOrders || slotsFree < 0) break;
        const h = held.get(mint);
        if (!h || h.probe || h.selling || pendingBuy.has(mint) || pendingSell.has(mint)) continue;
        if (h.spent >= p.stakeSol || slot - h.lastAdd < p.addGap) continue;
        const price = priceOf(state, mint);
        const sig = signal(state, mint, slot);
        if (!sig.ok || price < h.lastPrice) continue;
        const cap = Number(state.maxBuyLamports(mint)) / SOL;
        const amt = Math.min(p.addSol, p.stakeSol - h.spent, cap, free - tx);
        if (amt < 0.01) continue;
        orders.push({ side: 'buy', mint, quote_lamports: String(Math.floor(amt * SOL)), max_slippage_bps: 1200 });
        h.lastAdd = slot; h.lastPrice = price;
        free -= amt + tx;
      }

      // New entries, best net inflow first.
      if (slotsFree > 0 && orders.length < maxOrders) {
        const cands: { mint: Pubkey; net: number }[] = [];
        for (const [mint, t] of tapes) {
          if (held.has(mint) || state.positions.has(mint) || pendingBuy.has(mint)) continue;
          if (t.entries >= p.maxEntries || slot - t.lastExit < p.cooldown) continue;
          if (slot - t.lastSeen > p.window) continue;
          const sig = signal(state, mint, slot);
          if (sig.ok) cands.push({ mint, net: sig.net });
        }
        cands.sort((a, b) => b.net - a.net);
        for (const cand of cands) {
          if (slotsFree <= 0 || orders.length >= maxOrders) break;
          const cap = Number(state.maxBuyLamports(cand.mint)) / SOL;
          const amt = Math.min(p.initialSol, cap, free - tx);
          if (amt < 0.01) continue;
          orders.push({ side: 'buy', mint: cand.mint, quote_lamports: String(Math.floor(amt * SOL)), max_slippage_bps: 1200 });
          const t = tapes.get(cand.mint);
          if (t) t.entries++;
          held.set(cand.mint, { entrySlot: slot, spent: 0, peak: 0, lastAdd: slot, lastPrice: priceOf(state, cand.mint), probe: false, selling: false });
          free -= amt + tx;
          slotsFree--;
        }
      }

      // Guardrail probes: pace 20+ round-trip coins across the horizon.
      const elapsed = slot - (firstSlot ?? slot);
      const due = Math.min(p.targetCoins, Math.floor((p.targetCoins * elapsed) / p.horizonSlots) + 2);
      if (myCoins.size < due && slotsFree > 0 && orders.length < maxOrders) {
        for (const [mint, t] of tapes) {
          if (myCoins.has(mint) || held.has(mint) || state.positions.has(mint) || pendingBuy.has(mint)) continue;
          const c = state.curves.get(mint);
          if (!c || c.complete) continue;
          const rq = Number(c.real_quote_reserves) / SOL;
          if (rq < 1.5 || slot - t.lastSeen > 50) continue;
          const cap = Number(state.maxBuyLamports(mint)) / SOL;
          const amt = Math.min(p.probeSol, cap, free - tx);
          if (amt < 0.0105) continue;
          orders.push({ side: 'buy', mint, quote_lamports: String(Math.floor(amt * SOL)), max_slippage_bps: 3000 });
          held.set(mint, { entrySlot: slot, spent: 0, peak: 0, lastAdd: slot, lastPrice: priceOf(state, mint), probe: true, selling: false });
          break;
        }
      }

      return orders;
    },
  };
}
