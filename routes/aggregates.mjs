import express from 'express';
import fetch from 'node-fetch';

const API = 'https://api.open.fec.gov/v1';
const KEY = process.env.FEC_API_KEY;

const router = express.Router();

/* ---------------------------- tiny TTL cache ---------------------------- */
const CACHE = new Map();
const TTL_MS = 15 * 60 * 1000; // 15 minutes

const cacheGet = (k) => {
  const h = CACHE.get(k);
  if (!h) return null;
  if (Date.now() > h.exp) { CACHE.delete(k); return null; }
  return h.val;
};
const cacheSet = (k, v, ttl = TTL_MS) => CACHE.set(k, { val: v, exp: Date.now() + ttl });

/* ----------------------------- FEC helpers ----------------------------- */
async function fecGet(path, params = {}) {
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  url.searchParams.set('api_key', KEY);
  const res = await fetch(url.toString());
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    const err = new Error(`FEC ${res.status} ${res.statusText}: ${txt.slice(0,240)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function fecGetAll(path, params = {}) {
  const first = await fecGet(path, { ...params, per_page: 100, page: 1 });
  const out = [...(first.results || [])];
  const pages = first.pagination?.pages || 1;
  for (let p = 2; p <= pages; p++) {
    const j = await fecGet(path, { ...params, per_page: 100, page: p });
    out.push(...(j.results || []));
  }
  return out;
}

/* --------------------------- presidential map -------------------------- */
/**
 * The presidential map endpoints accept special aggregate IDs:
 *   P00000002 = Democrats, P00000003 = Republicans
 * We can fetch by party in one call per party.
 */
const PARTY_TO_AGG_ID = { DEM: 'P00000002', REP: 'P00000003' };

async function presidentialByStateForParty(year, partyCode) {
  const aggId = PARTY_TO_AGG_ID[partyCode];
  if (!aggId) return [];

  const rows = await fecGetAll('/presidential/contributions/by_state/', {
    election_year: year,
    candidate_id: aggId,
    sort: '-contribution_receipt_amount', // correct sort key for this endpoint
  });

  // Normalize to our internal shape
  // API fields: contribution_state (2-letter), contribution_receipt_amount
  return (rows || []).map(r => ({
    state: r.contribution_state || r.state,
    party: partyCode,
    amount: Number(r.contribution_receipt_amount || 0)
  })).filter(r => r.state && Number.isFinite(r.amount));
}

/* -------------------------- schedule A fallback ------------------------- */
/**
 * Only used if the presidential map endpoint fails/empties.
 * For presidential race, aggregate by candidate across states and roll up to party.
 */
async function scheduleAByStateForPresidential(year) {
  // Roster of presidential candidates for that election_year
  const roster = await fecGetAll('/candidates/', { office: 'P', election_year: year });
  const cands = roster
    .filter(r => r.candidate_id)
    .map(r => ({ id: r.candidate_id, party: r.party }));

  const acc = new Map(); // key: state|party -> amount

  for (const c of cands) {
    try {
      const rows = await fecGetAll('/schedules/schedule_a/by_state/by_candidate/', {
        candidate_id: c.id,
        two_year_transaction_period: year,
        election_full: true,
        per_page: 100
      });
      for (const r of rows) {
        const st = r.state || r.contribution_state;
        const amt = Number(r.total || r.contribution_receipt_amount || 0);
        const party = c.party || r.candidate_party_affiliation || r.party || null;
        if (!st || !party || !Number.isFinite(amt)) continue;
        const key = `${st}|${party}`;
        acc.set(key, (acc.get(key) || 0) + amt);
      }
    } catch {
      // swallow per-candidate failures
    }
  }

  return Array.from(acc, ([k, v]) => {
    const [state, party] = k.split('|');
    return { state, party, amount: v };
  });
}

/* ------------------------------- routes -------------------------------- */
/**
 * GET /api/aggregates/party-by-state?election_year=2024
 * Returns { election_year, source, results: [{state, party, amount}] }
 */
router.get('/party-by-state', async (req, res) => {
  const year = Number(req.query.election_year || req.query.cycle || 2024);
  const cacheKey = `party-by-state:${year}`;
  const hit = cacheGet(cacheKey);
  if (hit) return res.json(hit);

  try {
    // Primary: 1 call per party using the special aggregate IDs
    const [dem, rep] = await Promise.all([
      presidentialByStateForParty(year, 'DEM'),
      presidentialByStateForParty(year, 'REP'),
    ]);
    let results = [...dem, ...rep];
    let source = 'presidential_by_state_aggregate_ids';

    // Fallback if empty
    if (!results.length) {
      results = await scheduleAByStateForPresidential(year);
      source = 'schedule_a_fallback';
    }

    const payload = { election_year: year, source, results };
    cacheSet(cacheKey, payload);
    res.json(payload);
  } catch (err) {
    if (err.status === 404 || err.status === 422) {
      try {
        const results = await scheduleAByStateForPresidential(year);
        const payload = { election_year: year, source: 'schedule_a_fallback', results };
        cacheSet(cacheKey, payload);
        return res.json(payload);
      } catch (e2) {
        return res.status(502).json({ error: e2.message, election_year: year });
      }
    }
    res.status(err.status || 500).json({ error: err.message, election_year: year });
  }
});

/**
 * GET /api/aggregates/party-totals?election_year=2024
 * Sums the by-state results by party.
 */
router.get('/party-totals', async (req, res) => {
  const year = Number(req.query.election_year || req.query.cycle || 2024);
  const cacheKey = `party-totals:${year}`;
  const hit = cacheGet(cacheKey);
  if (hit) return res.json(hit);

  try {
    // Reuse the by-state logic so totals are consistent with the map
    const [dem, rep] = await Promise.all([
      presidentialByStateForParty(year, 'DEM'),
      presidentialByStateForParty(year, 'REP'),
    ]);
    let rows = [...dem, ...rep];
    let source = 'presidential_by_state_aggregate_ids';

    if (!rows.length) {
      rows = await scheduleAByStateForPresidential(year);
      source = 'schedule_a_fallback';
    }

    const totals = rows.reduce((acc, r) => {
      acc[r.party] = (acc[r.party] || 0) + (Number(r.amount) || 0);
      return acc;
    }, {});

    const payload = {
      election_year: year,
      source,
      results: Object.entries(totals).map(([party, amount]) => ({ party, amount }))
    };
    cacheSet(cacheKey, payload);
    res.json(payload);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message, election_year: year });
  }
});

export default router;
