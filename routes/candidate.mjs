import express from 'express';
import { getAll, getOne, ensureCycleParams } from '../lib/fecClient.mjs';

const router = express.Router();
const ID_RE = /^[PHS]\d{8}$/i;


import Bottleneck from 'bottleneck';
import { LRUCache } from 'lru-cache';

const limiter = new Bottleneck({ maxConcurrent: 4, minTime: 120 }); // ~8 req/s max
const urlCache = new LRUCache({ max: 600, ttl: 10 * 60 * 1000 });

async function fecFetchJSON(path, params = {}) {
  const API = 'https://api.open.fec.gov/v1';
  const KEY = process.env.FEC_API_KEY;
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  url.searchParams.set('api_key', KEY);
  const key = url.toString();

  const hit = urlCache.get(key);
  if (hit) return hit;

  const res = await limiter.schedule(() => fetch(key));
  if (!res.ok) {
    const txt = await res.text().catch(()=> '');
    const err = new Error(`FEC ${res.status} ${res.statusText}: ${txt.slice(0,200)}`);
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  urlCache.set(key, json);
  return json;
}

async function fecGetAllCached(path, params = {}) {
  const first = await fecFetchJSON(path, { ...params, per_page: 100, page: 1 });
  const out = [...(first.results || [])];
  const pages = first.pagination?.pages || 1;
  for (let p = 2; p <= pages; p++) {
    const j = await fecFetchJSON(path, { ...params, per_page: 100, page: p });
    out.push(...(j.results || []));
  }
  return out;
}


// ---------- helpers ----------
function up(s) { return (s || '').toUpperCase(); }
function norm(s) {
  return up(s).replace(/[.']/g, '').replace(/\s+/g, ' ').trim();
}
function splitParts(raw) {
  const t = String(raw || '');
  const [beforeComma, ...restParts] = t.split(',');
  const last = norm(beforeComma || t);
  const rest = norm(restParts.join(','));
  const sm = rest.match(/\(([A-Z]{2})\)/);
  const state = sm ? sm[1] : null;
  return { last, rest, state };
}

async function presRoster(election_year) {
  const rows = await getAll(
    '/presidential/contributions/by_candidate/',
    { election_year: Number(election_year) },
    { pageCap: 10, per_page: 100 }
  );
  return rows.map(r => ({
    candidate_id: r.candidate_id,
    last: norm(r.candidate_last_name),
    party: up(r.candidate_party_affiliation || 'OTHER'),
    net_receipts: Number(r.net_receipts || r.rounded_net_receipts || 0),
  }));
}

async function searchCandidates({ q, office, cycle, pageCap = 5 }) {
  return await getAll('/candidates/search/', { q, office, cycle }, { pageCap, per_page: 100 });
}

function scoreName(targetLast, recName) {
  const recLast = norm((recName || '').split(',')[0] || recName);
  if (!targetLast || !recLast) return 0;
  if (recLast === targetLast) return 3;
  if (recLast.includes(targetLast) || targetLast.includes(recLast)) return 2;
  return 1;
}

/**
 * Resolve to candidate_id; P uses presidential roster keyed by last name.
 * S/H ranks by office, cycle, state hint, and last-name match.
 */
async function resolveCandidateId(idOrName, cycle, office = 'P') {
  if (ID_RE.test(idOrName)) return up(idOrName);

  const raw = String(idOrName || '');
  const { last: wantLast, state: wantState } = splitParts(raw);

  const upperOffice = up(office || '');
  if (upperOffice === 'P' && Number(cycle)) {
    const roster = await presRoster(cycle);
    let hit = roster.find(r => r.last === wantLast) ||
              roster.find(r => r.last.includes(wantLast) || wantLast.includes(r.last));
    if (hit) return hit.candidate_id;
    // fall through to generic if not found (rare)
  }

  // generic (S/H and fallback)
  const results = [
    ...(await searchCandidates({ q: raw, office, cycle })),
    ...(await searchCandidates({ q: wantLast, office, cycle })),
  ];

  if (!results.length) {
    const err = new Error(`No candidate found for "${idOrName}" (office=${office}, cycle=${cycle})`);
    err.status = 404;
    throw err;
  }

  const wantCycle = Number(cycle);
  const ranked = results
    .filter(r => !upperOffice || up(r.office || '') === upperOffice)
    .map(r => ({
      rec: r,
      score:
        (Array.isArray(r.election_years) && r.election_years.includes(wantCycle) ? 10 : 0) +
        (wantState && r.state && up(r.state) === wantState ? 4 : 0) +
        scoreName(wantLast, r.name),
    }))
    .sort((a, b) => b.score - a.score);

  return (ranked[0] || results[0]).rec.candidate_id;
}

/** Pick an effective cycle for S/H if user chose an off-cycle year. */
function pickEffectiveCycle(candidateMeta, requestedCycle) {
  const years = Array.isArray(candidateMeta?.election_years) ? candidateMeta.election_years.slice().sort() : [];
  const req = Number(requestedCycle);
  if (!years.length) return req;
  // choose latest <= requested; else choose latest available
  const le = years.filter(y => y <= req);
  return (le.length ? le[le.length - 1] : years[years.length - 1]);
}

// ---------- routes ----------

/** BY-STATE with presidential -> generic fallback, and effective_cycle for S/H */
router.get('/:idOrName/by-state', async (req, res, next) => {
  try {
    const { idOrName } = req.params;
    const { cycle, office = 'P' } = req.query;
    const upperOffice = up(office);
    const id = await resolveCandidateId(idOrName, cycle, office);

    let effective_cycle = Number(cycle);
    let source = '';

    if (upperOffice === 'P') {
      // primary presidential endpoint
      let rows = await getAll(
        '/presidential/contributions/by_state/',
        { candidate_id: id, election_year: effective_cycle },
        { pageCap: 50, per_page: 100 }
      );
      source = 'presidential.by_state';
      if (!rows.length) {
        // fallback: generic schedule_a
        rows = await getAll(
          '/schedules/schedule_a/by_state/by_candidate/',
          { ...ensureCycleParams(cycle), candidate_id: id, election_full: true }
        );
        source = 'schedule_a.by_state';
        const mapped = rows.map(r => ({
          state: up(r.state || ''),
          amount: Number(r.total) || Number(r.contribution_receipt_amount) || 0,
        }));
        return res.json({ candidate_id: id, results: mapped, effective_cycle, source });
      }
      const mapped = rows.map(r => ({
        state: up(r.contribution_state || ''),
        amount: Number(r.contribution_receipt_amount || 0),
      }));
      return res.json({ candidate_id: id, results: mapped, effective_cycle, source });
    }

    // Senate/House: adjust to effective cycle if needed
    const profile = await getOne(`/candidate/${id}/`, {});
    const cand = profile?.results?.[0] || {};
    effective_cycle = pickEffectiveCycle(cand, cycle);

    const rows = await getAll(
      '/schedules/schedule_a/by_state/by_candidate/',
      { ...ensureCycleParams(effective_cycle), candidate_id: id, election_full: true }
    );
    source = 'schedule_a.by_state';

    const mapped = rows.map(r => ({
      state: up(r.state || ''),
      amount: Number(r.total) || Number(r.contribution_receipt_amount) || 0,
    }));
    res.json({ candidate_id: id, results: mapped, effective_cycle, source });
  } catch (e) { next(e); }
});

// Profile passthrough
router.get('/:idOrName/profile', async (req, res, next) => {
  try {
    const { idOrName } = req.params;
    const { cycle, office = 'P' } = req.query;
    const id = await resolveCandidateId(idOrName, cycle, office);
    const json = await getOne(`/candidate/${id}/`, {});
    res.json(json);
  } catch (e) { next(e); }
});

/** TOTALS with robust fallbacks and S/H effective cycle */
router.get('/:idOrName/totals', async (req, res, next) => {
  try {
    const { idOrName } = req.params;
    const { cycle, office = 'P' } = req.query;
    const upperOffice = up(office);
    const id = await resolveCandidateId(idOrName, cycle, office);

    let effective_cycle = Number(cycle);
    let results = [];
    let source = '';

    if (upperOffice === 'P') {
      // primary
      results = await getAll('/presidential/financial_summary/', {
        candidate_id: id, election_year: effective_cycle
      });
      source = 'presidential.financial_summary';

      if (!results.length) {
        // fallback 1: roster net_receipts
        const roster = await presRoster(effective_cycle);
        const r = roster.find(x => x.candidate_id === id);
        if (r) {
          results = [{ candidate_id: id, election_year: effective_cycle, net_receipts: r.net_receipts }];
          source = 'presidential.by_candidate';
        } else {
          // fallback 2: sum presidential by_state
          const bs = await getAll('/presidential/contributions/by_state/', {
            candidate_id: id, election_year: effective_cycle
          });
          if (bs.length) {
            const sum = bs.reduce((s, x) => s + Number(x.contribution_receipt_amount || 0), 0);
            results = [{ candidate_id: id, election_year: effective_cycle, net_receipts: sum }];
            source = 'presidential.by_state.sum';
          } else {
            // fallback 3: generic schedule_a sum (last resort)
            const sa = await getAll('/schedules/schedule_a/by_state/by_candidate/', {
              ...ensureCycleParams(effective_cycle), candidate_id: id, election_full: true
            });
            const sum = sa.reduce((s, x) =>
              s + (Number(x.total) || Number(x.contribution_receipt_amount) || 0), 0);
            results = [{ candidate_id: id, election_year: effective_cycle, net_receipts: sum }];
            source = 'schedule_a.by_state.sum';
          }
        }
      }

      return res.json({ candidate_id: id, results, effective_cycle, source });
    }

    // Senate/House: pick effective cycle and use candidate totals
    const profile = await getOne(`/candidate/${id}/`, {});
    const cand = profile?.results?.[0] || {};
    effective_cycle = pickEffectiveCycle(cand, cycle);

    results = await getAll(`/candidate/${id}/totals/`, {
      ...ensureCycleParams(effective_cycle), election_full: true
    });
    source = 'candidate.totals';

    res.json({ candidate_id: id, results, effective_cycle, source });
  } catch (e) { next(e); }
});

/** SUMMARY for UI (includes in/out-of-state split and effective_cycle) */
router.get('/:idOrName/summary', async (req, res, next) => {
  try {
    const { idOrName } = req.params;
    const { cycle, office = 'P' } = req.query;
    const upperOffice = up(office);
    const id = await resolveCandidateId(idOrName, cycle, office);

    // Profile for candidate display data
    const profileJson = await getOne(`/candidate/${id}/`, {});
    const prof = (profileJson?.results && profileJson.results[0]) || {};
    const party = prof?.party || prof?.party_full || 'OTHER';
    const candidate_state = up(prof?.state || prof?.candidate_state || '') || null;

    // We'll return these normalized keys the UI expects:
    //   candidate, by_state (alias of byState), totals (with receipts/total_receipts)
    let byState = [];
    let totals = {};
    let effective_cycle = Number(cycle);
    let totals_source = '';
    let byState_source = '';

    if (upperOffice === 'P') {
      // by-state with fallback
      let bs = await getAll('/presidential/contributions/by_state/', {
        candidate_id: id, election_year: effective_cycle
      }, { pageCap: 50, per_page: 100 });
      byState_source = 'presidential.by_state';

      if (!bs.length) {
        bs = await getAll('/schedules/schedule_a/by_state/by_candidate/', {
          ...ensureCycleParams(effective_cycle), candidate_id: id, election_full: true
        });
        byState = bs.map(r => ({
          state: up(r.state || ''),
          amount: Number(r.total) || Number(r.contribution_receipt_amount) || 0,
        }));
        byState_source = 'schedule_a.by_state';
      } else {
        byState = bs.map(r => ({
          state: up(r.contribution_state || ''),
          amount: Number(r.contribution_receipt_amount || 0)
        }));
      }

      // totals with resilient chain -> normalize into { receipts, total_receipts }
      const fin = await getAll('/presidential/financial_summary/', {
        candidate_id: id, election_year: effective_cycle
      });
      if (fin.length) {
        const f = fin[0];
        const net = Number(f.net_receipts || f.rounded_net_receipts || 0);
        totals = { receipts: net, total_receipts: net, net_receipts: net };
        totals_source = 'presidential.financial_summary';
      } else {
        const roster = await presRoster(effective_cycle);
        const r = roster.find(x => x.candidate_id === id);
        if (r) {
          const net = Number(r.net_receipts || 0);
          totals = { receipts: net, total_receipts: net, net_receipts: net };
          totals_source = 'presidential.by_candidate';
        } else if (byState.length) {
          const sum = byState.reduce((s, x) => s + x.amount, 0);
          totals = { receipts: sum, total_receipts: sum, net_receipts: sum };
          totals_source = 'presidential.by_state.sum';
        } else {
          const sa = await getAll('/schedules/schedule_a/by_state/by_candidate/', {
            ...ensureCycleParams(effective_cycle), candidate_id: id, election_full: true
          });
          const sum = sa.reduce((s, x) =>
            s + (Number(x.total) || Number(x.contribution_receipt_amount) || 0), 0);
          totals = { receipts: sum, total_receipts: sum, net_receipts: sum };
          totals_source = 'schedule_a.by_state.sum';
        }
      }
    } else {
      // Senate/House with effective cycle normalization
      const cand = prof;
      effective_cycle = pickEffectiveCycle(cand, cycle);

      const bs = await getAll('/schedules/schedule_a/by_state/by_candidate/', {
        ...ensureCycleParams(effective_cycle), candidate_id: id, election_full: true
      });
      byState = bs.map(r => ({
        state: up(r.state || ''),
        amount: Number(r.total) || Number(r.contribution_receipt_amount) || 0
      }));
      byState_source = 'schedule_a.by_state';

      const totalsArr = await getAll(`/candidate/${id}/totals/`, {
        ...ensureCycleParams(effective_cycle), election_full: true
      });
      const t = totalsArr.find(x => Number(x.cycle) === Number(effective_cycle)) || totalsArr[0] || {};
      const val = Number(t.receipts || t.total_receipts || 0);
      totals = { receipts: val, total_receipts: val };
      totals_source = 'candidate.totals';
    }

    // in/out-of-state split
    let inState = 0, outState = 0;
    if (candidate_state) {
      for (const r of byState) {
        if (r.state === candidate_state) inState += r.amount;
        else outState += r.amount;
      }
    } else {
      outState = byState.reduce((s, r) => s + r.amount, 0);
    }

    // return a minimal "candidate" object for UI
    const candidate = {
      candidate_id: id,
      name: prof?.name || id,
      office: prof?.office || null,
      office_full: prof?.office_full || null,
      state: prof?.state || null,
      party
    };

    res.json({
      candidate_id: id,
      candidate,
      party,
      candidate_state,
      totals,             // <-- normalized
      totalsForCycle: totals, // keep for any older callers
      by_state: byState,  // <-- alias for UI compatibility
      byState,            // also present
      inState,
      outState,
      effective_cycle,
      meta: { effective_cycle },
      source: { totals: totals_source, byState: byState_source }
    });
  } catch (e) { next(e); }
});


export default router;
