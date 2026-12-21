import { Hono } from 'hono';
import { accessAuthMiddleware, type WorkerEnv } from './auth';
import { companiesRouter } from './routes/companies';
import { activitiesRouter } from './routes/activities';
import { assetsRouter } from './routes/assets';
import { phase3Router } from './routes/phase3';
import { statsRouter } from './routes/stats';

const app = new Hono<{ Bindings: WorkerEnv }>();

// Error handling with structured JSON logging
app.onError((err, c) => {
  console.error(JSON.stringify({ level: 'error', path: c.req.path, message: err.message }));
  return c.json({ error: 'حدث خطأ داخلي في الخادم' }, 500);
});

// Cloudflare Access JWT verification on all /api/* (except /api/health and /cv/:token)
app.use('*', accessAuthMiddleware);

// Health check
app.get('/api/health', (c) => {
  return c.json({ ok: true, service: 'ziyarat', time: new Date().toISOString() });
});

// Public revocable CV PDF endpoint (the ONLY path excluded from Cloudflare Access)
app.get('/cv/:token', async (c) => {
  const token = c.req.param('token');
  if (!token || token.length < 16) {
    return c.text('Not Found', 404);
  }
  const row = await c.env.DB.prepare(
    `SELECT filename, mime_type, pdf_blob, is_revoked FROM cvs WHERE share_token = ?`
  )
    .bind(token)
    .first<{ filename: string; mime_type: string; pdf_blob: ArrayBuffer | number[]; is_revoked: number }>();

  if (!row || row.is_revoked) {
    return c.text('CV link not found or revoked', 404);
  }

  const bytes = row.pdf_blob instanceof ArrayBuffer ? new Uint8Array(row.pdf_blob) : new Uint8Array(row.pdf_blob);
  const safeFilename = row.filename.replace(/[^\w.\-\u0600-\u06ff]+/g, '_');

  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': row.mime_type || 'application/pdf',
      'Content-Disposition': `inline; filename="${encodeURIComponent(safeFilename)}"`,
      'Cache-Control': 'private, max-age=300',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
});

// Mount API routers
app.route('/api/companies', companiesRouter);
app.route('/api', activitiesRouter);
app.route('/api', assetsRouter);
app.route('/api', phase3Router);
app.route('/api', statsRouter);

export default app;
