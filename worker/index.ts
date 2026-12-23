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

const BOT_UA_RE =
  /whatsapp|facebookexternalhit|facebot|slackbot|linkedinbot|twitterbot|telegrambot|discordbot|googlebot|bingbot|applebot|bot\b|crawler|spider|preview|curl|wget|python-requests|headless|scanner|barracuda|proofpoint|mimecast|microsoft office|outlook/i;

// Public revocable CV PDF endpoint (the ONLY path excluded from Cloudflare Access)
app.get('/cv/:token', async (c) => {
  const token = c.req.param('token');
  if (!token || token.length < 16) {
    return c.text('Not Found', 404);
  }
  const row = await c.env.DB.prepare(
    `SELECT id, filename, mime_type, pdf_blob, is_revoked FROM cvs WHERE share_token = ?`
  )
    .bind(token)
    .first<{ id: string; filename: string; mime_type: string; pdf_blob: ArrayBuffer | number[]; is_revoked: number }>();

  if (!row || row.is_revoked) {
    return c.text('CV link not found or revoked', 404);
  }

  // Skip analytics for self-preview/share (?self=1), HEAD probes, and continuation Range chunks (start > 0)
  const isSelf = c.req.query('self') === '1';
  const rangeHeader = c.req.header('range') || '';
  const rangeMatch = rangeHeader.match(/bytes=(\d+)-/i);
  const isContinuationRange = Boolean(rangeMatch && Number.parseInt(rangeMatch[1], 10) > 0);
  const shouldLogView = !isSelf && c.req.method !== 'HEAD' && !isContinuationRange;

  if (shouldLogView) {
    // Record view (with bot/preview detection & safe company_id lookup)
    const rawCompanyId = c.req.query('c')?.trim() || null;
    const ua = (c.req.header('user-agent') || '').slice(0, 240);
    const isBot = !ua || BOT_UA_RE.test(ua) ? 1 : 0;
    const viewId = crypto.randomUUID();
    const viewedAt = new Date().toISOString();

    const recordView = async () => {
      try {
        await c.env.DB.prepare(
          `INSERT INTO cv_views (id, cv_id, company_id, viewed_at, user_agent, is_bot)
           VALUES (?, ?, (SELECT id FROM companies WHERE id = ?), ?, ?, ?)`
        )
          .bind(viewId, row.id, rawCompanyId, viewedAt, ua || null, isBot)
          .run();
      } catch {
        // Never block CV delivery if analytics insert fails
      }
    };

    if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
      c.executionCtx.waitUntil(recordView());
    } else {
      await recordView();
    }
  }

  const bytes = row.pdf_blob instanceof ArrayBuffer ? new Uint8Array(row.pdf_blob) : new Uint8Array(row.pdf_blob);
  const safeFilename = row.filename.replace(/[^\w.\-\u0600-\u06ff]+/g, '_');

  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': row.mime_type || 'application/pdf',
      'Content-Disposition': `inline; filename="${encodeURIComponent(safeFilename)}"`,
      'Cache-Control': 'private, no-cache',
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
