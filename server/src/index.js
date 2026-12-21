import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

import { pool } from '../db/pool.js';
import { runMigrationsAndSeed } from '../db/migrate.js';
import { loadKeyCache, keyCache } from './crypto/ed25519.js';
import { startLogFlusher } from './services/logBuffer.js';

import adminRoutes from './routes/admin.js';
import authRoutes from './routes/auth.js';
import batchRoutes from './routes/batches.js';
import labRoutes from './routes/lab.js';
import verifyRoutes from './routes/verify.js';
import demoRoutes from './routes/demo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const app = express();
app.set('trust proxy', true);

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({
      status: 'ok',
      db: 'connected',
      cached_keys: keyCache.size,
      node_env: process.env.NODE_ENV || 'development',
    });
  } catch (err) {
    res.status(503).json({ status: 'error', db: err.message });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api', authRoutes);
app.use('/api/lab', labRoutes);
app.use('/api', adminRoutes);
app.use('/api', batchRoutes);
app.use('/api', verifyRoutes);
app.use('/api/demo', demoRoutes);

// Serve built React SPA from client/dist if present
const clientDist = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

const PORT = Number(process.env.PORT || 3000);

async function bootstrap() {
  await runMigrationsAndSeed();
  const keyCount = await loadKeyCache(pool);
  console.log(`[Crypto] Loaded ${keyCount} Ed25519 signing key(s) into memory.`);
  startLogFlusher(pool, 250);
  app.listen(PORT, () => {
    console.log(`[DRISTHI Server] Running on http://localhost:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('[Startup Error]', err);
  process.exit(1);
});
