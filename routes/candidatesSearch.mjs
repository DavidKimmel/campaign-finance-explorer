// routes/candidatesSearch.mjs
import express from 'express';
import fetch from 'node-fetch';

const API = 'https://api.open.fec.gov/v1';
const KEY = process.env.FEC_API_KEY;
const router = express.Router();

async function fecGet(path, params = {}) {
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  url.searchParams.set('api_key', KEY);
  const r = await fetch(url.toString());
  if (!r.ok) {
    const t = await r.text().catch(()=> '');
    const e = new Error(`FEC ${r.status}: ${t.slice(0,180)}`);
    e.status = r.status;
    throw e;
  }
  return r.json();
}

const up = s => String(s||'').toUpperCase();
const normLast = s => up(String(s||'').split(',')[0]).replace(/[.']/g,'').trim();

function score(rec, want) {
  const wantCycle = Number(want.cycle) || 2024;
  const inCycle = Array.isArray(rec.election_years) && rec.election_years.includes(wantCycle);
  const officeHit = !want.office || up(rec.office) === up(want.office);
  const stateHit  = want.state && rec.state ? up(rec.state) === up(want.state) : false;

  const rl = normLast(rec.name);
  const wl = normLast(want.q);
  let nameScore = 0;
  if (wl) nameScore = rl === wl ? 3 : (rl.includes(wl) || wl.includes(rl) ? 2 : 1);

  return (inCycle ? 10 : 0) + (officeHit ? 5 : 0) + (stateHit ? 4 : 0) + nameScore;
}

const ALLOW = new Set([
  'q','election_year','cycle','office','state','page','per_page','sort',
  'has_raised_funds','is_active_candidate'
]);

router.get('/', async (req, res) => {
  try {
    const q = req.query || {};
    const params = new URLSearchParams();

    // alias: cycle → election_year (FEC accepts both; we normalize)
    const yr = q.election_year || q.cycle;
    if (yr) params.set('election_year', yr);

    for (const k of ALLOW) {
      if (k === 'election_year' || k === 'cycle') continue; // handled above
      if (q[k] != null && q[k] !== '') params.set(k, q[k]);
    }

    // sensible defaults for relevance + speed
    if (!params.has('has_raised_funds'))   params.set('has_raised_funds', 'true');
    if (!params.has('is_active_candidate')) params.set('is_active_candidate', 'true');
    params.set('per_page', Math.min(Number(q.per_page || 10), 25).toString());

    params.set('api_key', process.env.FEC_API_KEY);

    const url = `https://api.open.fec.gov/v1/candidates/search/?${params}`;
    const resp = await fetch(url, { headers: proxyCacheHeaders(req) });
    pipeFetch(resp, res);
  } catch (e) {
    console.error(e); res.status(500).json({ error: 'candidates search failed' });
  }
});


export default router;
