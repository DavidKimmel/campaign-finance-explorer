import express from 'express';
import { getAll, uniqBy } from '../lib/fecClient.mjs';

const router = express.Router();

// GET /api/candidates/search?q=&office=P|S|H&cycle=2024&state=VA&limit=20
router.get('/search', async (req,res,next)=>{
  try {
    const { q='', office, cycle, state, limit='100' } = req.query;
    const params = { q, office, cycle, state };
    const out = await getAll('/candidates/search/', params, { pageCap: 5, per_page: 100 });
    const deduped = uniqBy(out, r => r.candidate_id);
    const lim = Math.max(1, Math.min(Number(limit)||100, 200));
    res.json({ count: deduped.length, results: deduped.slice(0, lim) });
  } catch (e) { next(e); }
});

// GET /api/candidates/suggest?q=bid&office=P&cycle=2024&limit=12
router.get('/suggest', async (req,res,next)=>{
  try {
    const { q='', office, cycle, limit='12' } = req.query;
    if ((q||'').trim().length < 3) return res.json({ results: [] });
    const out = await getAll('/candidates/search/', { q, office, cycle }, { pageCap: 3, per_page: 100 });
    const deduped = uniqBy(out, r => r.candidate_id).map(r => ({
      candidate_id: r.candidate_id,
      name: r.name,
      office: r.office,
      office_full: r.office_full,
      party: r.party,
      state: r.state || r.candidate_state || null
    }));
    const lim = Math.max(1, Math.min(Number(limit)||12, 50));
    res.json({ results: deduped.slice(0, lim) });
  } catch (e) { next(e); }
});

export default router;
