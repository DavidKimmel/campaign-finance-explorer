// /routes/candidatesTotals.mjs (ESM)
import express from 'express';

const router = express.Router();
const BASE = 'https://api.open.fec.gov/v1/candidates/totals/';

// Helper: build query string safely (supports repeated candidate_id)
function buildParams(q) {
  const params = new URLSearchParams();

  // election year normalization: allow ?cycle=YYYY or ?election_year=YYYY
  const yr = q.election_year || q.cycle;
  if (yr) params.set('election_year', yr);

  // allow-list the common filters
  const ALLOW = [
    'office', 'state', 'party',
    'is_active_candidate', 'has_raised_funds',
    'min_receipts', 'min_cash_on_hand_end_period',
    'page', 'per_page', 'sort'
  ];
  for (const k of ALLOW) {
    if (q[k] != null && q[k] !== '') params.set(k, q[k]);
  }

  // candidate_id can be single, comma-delimited, or repeated
  const ids = []
    .concat(q['candidate_id[]'] || [])
    .concat(q.candidate_id || [])
    .flatMap(v => Array.isArray(v) ? v : String(v).split(','))
    .map(s => s.trim())
    .filter(Boolean);
  ids.forEach(id => params.append('candidate_id', id));

  // sensible defaults
  if (!params.has('is_active_candidate')) params.set('is_active_candidate', 'true');
  if (!params.has('has_raised_funds'))    params.set('has_raised_funds', 'true');
  if (!params.has('sort'))                params.set('sort', '-receipts');
  params.set('per_page', Math.min(Number(q.per_page || 50), 100).toString());

  // API key
  params.set('api_key', process.env.FEC_API_KEY || '');

  return params.toString();
}

router.get('/', async (req, res) => {
  try {
    const url = `${BASE}?${buildParams(req.query || {})}`;
    const upstream = await fetch(url);
    const body = await upstream.text(); // preserve FEC payload verbatim
    res.status(upstream.status);
    // forward content-type if present
    const ct = upstream.headers.get('content-type');
    if (ct) res.set('content-type', ct);
    res.send(body);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'candidates totals failed' });
  }
});

export default router;
