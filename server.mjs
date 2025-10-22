import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import morgan from 'morgan';
import path from 'path';
import { fileURLToPath } from 'url';

import candidatesSearch from './routes/candidatesSearch.mjs'; // strict search
import candidatesRouter from './routes/candidates.mjs';       // suggest + misc
import candidateRouter from './routes/candidate.mjs';
import aggregatesRouter from './routes/aggregates.mjs';

import candidatesTotals from './routes/candidatesTotals.mjs';


const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express(); // <-- create app first

// API should always send fresh JSON (no ETag / 304 games)
app.set('etag', false);
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});


app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      "script-src": ["'self'", "https://unpkg.com", "https://cdn.jsdelivr.net"],
      "style-src": ["'self'", "'unsafe-inline'", "https://unpkg.com", "https://cdn.jsdelivr.net"],
      "img-src": ["'self'", "data:", "https://tile.openstreetmap.org", "https://*.tile.openstreetmap.org"],
      "connect-src": ["'self'", "https://unpkg.com", "https://cdn.jsdelivr.net"],
      "worker-src": ["'self'", "blob:"],
      "object-src": ["'none'"]
    }
  }
}));

app.use(cors());
app.use(compression());
app.use(express.json());
app.use(morgan('dev'));

app.get('/api/health', (_req,res)=> res.json({ ok:true, ts:new Date().toISOString() }));

// Mount strict search FIRST so it wins for /api/candidates/search
app.use('/api/candidates', candidatesSearch);
// Other candidate routes (e.g., /suggest) still live here
app.use('/api/candidates', candidatesRouter);
app.use('/api/candidate', candidateRouter);
app.use('/api/aggregates', aggregatesRouter);

app.use(express.static(path.join(__dirname, 'public')));

// JSON error handler
app.use((err, req, res, _next) => {
  console.error(err);
  const status = Number(err.status || err.statusCode || 500);
  res.status(status).json({ error: true, status, message: err.message || 'Internal Server Error' });
});
app.use('/api/candidates/totals', candidatesTotals);

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`FEC clean explorer listening on http://localhost:${port}`));
