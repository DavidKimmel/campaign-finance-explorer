import Bottleneck from 'bottleneck';
import fetch from 'node-fetch';
import { LRUCache } from 'lru-cache';

const BASE = 'https://api.open.fec.gov/v1';
const API_KEY = process.env.FEC_API_KEY || 'DEMO_KEY';
const MAX_PER_MIN = Number(process.env.FEC_MAX_REQUESTS_PER_MIN || 60);
const CONCURRENCY = Number(process.env.FEC_CONCURRENCY || 1);
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS || 10*60*1000);
const PAGINATION_CAP = Number(process.env.PAGINATION_CAP || 20);

const limiter = new Bottleneck({
  minTime: Math.ceil(60000 / Math.max(1, MAX_PER_MIN)),
  maxConcurrent: Math.max(1, CONCURRENCY)
});

const cache = new LRUCache({ max: 500, ttl: CACHE_TTL_MS });

function qs(params) {
  const usp = new URLSearchParams();
  for (const [k,v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach(x => usp.append(k, x));
    else usp.set(k, String(v));
  }
  return usp.toString();
}

async function httpGet(path, params={}, { timeoutMs=25000, retries=2 }={}) {
  const url = `${BASE}${path}?${qs({ ...params, api_key: API_KEY })}`;
  const ck = `GET ${url}`;
  const cached = cache.get(ck);
  if (cached) return cached;

  let lastErr;
  for (let attempt=0; attempt<=retries; attempt++) {
    const controller = new AbortController();
    const t = setTimeout(()=>controller.abort(), timeoutMs);
    try {
      const resp = await limiter.schedule(() => fetch(url, { signal: controller.signal }));
      clearTimeout(t);
      if (!resp.ok) {
        const text = await resp.text();
        const err = new Error(`HTTP ${resp.status}: ${text.slice(0,200)}`);
        err.status = resp.status;
        throw err;
      }
      const json = await resp.json();
      cache.set(ck, json);
      return json;
    } catch (err) {
      lastErr = err;
      if (attempt >= retries) break;
      await new Promise(r => setTimeout(r, Math.min(1000*(2**attempt), 4000)));
    }
  }
  throw lastErr;
}

export async function getAll(path, params={}, { pageCap=PAGINATION_CAP, per_page=100 }={}) {
  const results = [];
  let page = 1;
  while (true) {
    const json = await httpGet(path, { ...params, per_page, page });
    const { pagination, results: chunk=[] } = json || {};
    results.push(...chunk);
    const pages = pagination?.pages || 0;
    if (page >= pages || page >= pageCap) break;
    page++;
  }
  return results;
}

export async function getOne(path, params={}) {
  return httpGet(path, params);
}

export function uniqBy(arr, keyFn) {
  const seen = new Set();
  const out = [];
  for (const item of arr || []) {
    const k = keyFn(item);
    if (!seen.has(k)) { seen.add(k); out.push(item); }
  }
  return out;
}

export function ensureCycleParams(cycle) {
  const c = Number(cycle);
  if (!Number.isFinite(c)) return {};
  return { cycle: c, two_year_transaction_period: c };
}
