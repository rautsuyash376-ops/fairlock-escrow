import express, { type NextFunction, type Request, type Response } from 'express';
import { ensureDbReady } from './db.ts';
import { asyncHandler } from './middleware/auth.ts';
import { createRateLimiter } from './middleware/rateLimit.ts';
import authRoutes from './routes/authRoutes.ts';
import dealRoutes from './routes/dealRoutes.ts';
import statsRoutes from './routes/statsRoutes.ts';
import { getBlockchainConfig } from './services/blockchain.ts';

export function createApiApp(): express.Express {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  const configuredOrigins = (process.env.ALLOWED_ORIGINS || process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      const host = req.get('x-forwarded-host') || req.get('host') || '';
      const isSameHost =
        Boolean(host) && (origin === `https://${host}` || origin === `http://${host}`);
      const isLocal =
        origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:');
      const isAllowed =
        configuredOrigins.includes(origin) ||
        isSameHost ||
        (process.env.NODE_ENV !== 'production' && isLocal);

      if (isAllowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
      }
    }

    // Security headers
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Rate limiting (disabled only when explicitly running isolated automated test suite)
  if (process.env.DISABLE_RATE_LIMIT !== 'true') {
    const readLimiter = createRateLimiter({
      windowMs: 60_000,
      maxRequests: 150,
      prefix: 'read',
    });
    const writeLimiter = createRateLimiter({
      windowMs: 60_000,
      maxRequests: 40,
      prefix: 'write',
    });

    app.use('/api', (req, res, next) => {
      if (req.method === 'GET' || req.method === 'HEAD') {
        readLimiter(req, res, next);
      } else {
        writeLimiter(req, res, next);
      }
    });
  }

  app.get(
    '/api/health',
    asyncHandler(async (_req, res) => {
      await ensureDbReady();
      const cfg = getBlockchainConfig();
      res.json({
        status: 'ok',
        network: cfg.networkName,
        chainId: cfg.chainId,
        timestamp: new Date().toISOString(),
      });
    })
  );

  app.use('/api/auth', authRoutes);
  app.use('/api/deals', dealRoutes);
  app.use('/api/stats', statsRoutes);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Centralized error handler: returns 400 for malformed JSON and safe 500 otherwise
  app.use(
    (
      err: Error & { status?: number; type?: string },
      _req: Request,
      res: Response,
      _next: NextFunction
    ) => {
      if (err.type === 'entity.parse.failed' || err.status === 400) {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
      if (err.type === 'entity.too.large' || err.status === 413) {
        res.status(413).json({ error: 'Request payload is too large.' });
        return;
      }
      console.error('[FairLock API Error]', err.message);
      res.status(500).json({ error: 'Unexpected server error. Please try again.' });
    }
  );

  return app;
}
