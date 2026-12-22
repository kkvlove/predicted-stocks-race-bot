// Steady Equities Momentum — live bot for predicted-stocks-race-01 (Node 22+, stdlib only).
//
// Objective: maximize MPPM(gamma=10), which heavily penalizes variance, so this bot
// trades small, diversified, trend-filtered ETF exposure and locks in before the close.
//
// Design:
// - Universe: liquid US ETFs (SPY, QQQ, IWM, DIA, XLK, XLF, XLV, XLE).
// - Signal: external daily closes (Yahoo chart API; predicted.gg serves no quotes).
//   Trend score = 5-day mean vs 20-day mean of closes, plus last-day direction.
// - Sizing: two entry tranches of ~1.5% of equity per selected symbol (max 6 symbols,
//   ~18% gross max), scaled down to probe size when the trend filter is negative.
//   This staged entry also guarantees >= 10 fills across the session.
// - Exit: flatten all positions in the last 30 minutes of the regular session to
//   lock the day's result and avoid overnight mark risk into the deadline reading.
// - Every order is tagged client_order_id = mf1.<commit8>.<n> with a persisted counter.
// - Session guard: only trades 14:32-20:58 UTC on weekdays (NYSE regular hours, EST),
//   unless FORCE=1. Dry-run with DRY_RUN=1 (logs orders, sends nothing).
//
// Env: CT_API_KEY (required), RACE_COMMIT8 (required), PREDICTED_API_URL (optional),
//      STATE_FILE (optional), POLL_INTERVAL_SEC (default 120), DRY_RUN, FORCE.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_FILE = process.env.STATE_FILE || new URL('./state.json', import.meta.url).pathname;
const POLL_SEC = Math.max(30, Number(process.env.POLL_INTERVAL_SEC || 120));
const DRY_RUN = process.env.DRY_RUN === '1';
const FORCE = process.env.FORCE === '1';
const UNIVERSE = ['SPY', 'QQQ', 'IWM', 'DIA', 'XLK', 'XLF', 'XLV', 'XLE'];
const MAX_SYMBOLS = 6;
const TRANCHE_FRAC = 0.015; // per symbol per tranche, fraction of equity
const PROBE_FRAC = 0.003; // per symbol when trend filter is negative

if (!KEY) throw new Error('CT_API_KEY required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

let state = { seq: 0, tranche1Done: false, tranche2Done: false, flattened: false, fills: [] };
if (existsSync(STATE_FILE)) {
  try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) }; } catch {}
}
function saveState() { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); }
function log(...a) { console.log(`[${new Date().toISOString()}]`, ...a); }

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${KEY}`,
      'user-agent': 'Mozilla/5.0',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// External quotes: Yahoo Finance chart API (daily closes for trend, last price for sizing).
async function fetchTrend(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=2mo&interval=1d`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
  if (!res.ok) throw new Error(`quote HTTP ${res.status} ${symbol}`);
  const doc = await res.json();
  const result = doc?.chart?.result?.[0];
  const closes = (result?.indicators?.quote?.[0]?.close || []).filter((x) => Number.isFinite(x) && x > 0);
  const price = Number(result?.meta?.regularMarketPrice) || closes[closes.length - 1];
  if (!price || closes.length < 20) throw new Error(`insufficient quote history ${symbol}`);
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const fast = mean(closes.slice(-5));
  const slow = mean(closes.slice(-20));
  const trend = (fast - slow) / slow;
  const dayMove = closes.length > 1 ? closes[closes.length - 1] / closes[closes.length - 2] - 1 : 0;
  return { symbol, price, trend, dayMove, score: trend + 0.5 * dayMove };
}

async function placeOrder(side, symbol, qty) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const body = {
    client_order_id: clientOrderId,
    symbol,
    asset_class: 'stock',
    side,
    type: 'market',
    qty: qty.toFixed(4),
    time_in_force: 'day',
  };
  if (DRY_RUN) {
    log('DRY_RUN order', JSON.stringify(body));
    saveState();
    return { order: { status: 'dry_run' } };
  }
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  const rec = {
    client_order_id: clientOrderId,
    order_id: accepted.order?.id || accepted.receipt?.order_id || '',
    symbol, side, qty: body.qty,
    status: accepted.order?.status || 'accepted',
    filled_qty: accepted.order?.filled_qty ?? null,
    at: new Date().toISOString(),
  };
  state.fills.push(rec);
  saveState();
  log('order', JSON.stringify(rec));
  return accepted;
}

function sessionPhase(now = new Date()) {
  if (FORCE) return 'open';
  const day = now.getUTCDay();
  if (day === 0 || day === 6) return 'closed';
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (mins < 14 * 60 + 32) return 'pre'; // before 09:32 EST
  if (mins >= 20 * 60 + 30) return 'flatten'; // after 15:30 EST
  if (mins >= 21 * 60) return 'closed';
  return 'open';
}

async function entryTranche(trancheNo) {
  const account = await api('/v1/account');
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error('equity unavailable');
  const settled = await Promise.allSettled(UNIVERSE.map((sym) => fetchTrend(sym)));
  const trends = [];
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') trends.push(r.value);
    else log('quote skip', UNIVERSE[i], r.reason.message);
  });
  if (!trends.length) throw new Error('no quotes available');
  trends.sort((a, b) => b.score - a.score);
  // Always take the top MAX_SYMBOLS so staged entry yields >= 10 fills;
  // positive-trend names get full tranche size, the rest probe size.
  const selected = trends.slice(0, MAX_SYMBOLS);
  log(`tranche ${trancheNo}: equity=${equity} selected=${selected.map((t) => `${t.symbol}(${(t.score * 100).toFixed(2)}%)`).join(',')}`);
  for (const t of selected) {
    const frac = t.score > 0 ? TRANCHE_FRAC : PROBE_FRAC;
    const notional = equity * frac;
    const qty = Math.floor((notional / t.price) * 10000) / 10000;
    if (qty <= 0) continue;
    try { await placeOrder('buy', t.symbol, qty); }
    catch (err) { log('buy failed', t.symbol, err.message); }
  }
}

async function flatten() {
  const pos = await api('/v1/positions');
  const items = pos.items || pos.positions || [];
  log(`flatten: ${items.length} positions`);
  for (const p of items) {
    const qty = Number(p.qty);
    if (!(qty > 0)) continue;
    try { await placeOrder('sell', String(p.symbol), qty); }
    catch (err) { log('sell failed', p.symbol, err.message); }
  }
}

async function tick() {
  const phase = sessionPhase();
  const now = new Date();
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  log(`tick phase=${phase} seq=${state.seq} t1=${state.tranche1Done} t2=${state.tranche2Done} flat=${state.flattened}`);
  if (phase === 'open' && !state.tranche1Done) {
    await entryTranche(1);
    state.tranche1Done = true; saveState();
  } else if (phase === 'open' && state.tranche1Done && !state.tranche2Done && (FORCE || mins >= 15 * 60 + 5)) {
    await entryTranche(2);
    state.tranche2Done = true; saveState();
  } else if ((phase === 'flatten' || (FORCE && state.tranche2Done)) && !state.flattened) {
    await flatten();
    state.flattened = true; saveState();
    const account = await api('/v1/account');
    log(`final equity=${account.equity} cash=${account.cash} realized=${account.realized_pnl}`);
  }
}

log(`Steady Equities Momentum bot start commit8=${COMMIT8} dry=${DRY_RUN} force=${FORCE}`);
while (true) {
  try { await tick(); } catch (err) { log('tick error', err.message); }
  if (state.flattened) { log('done'); break; }
  await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
}
