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

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Public revocable CV PDF endpoint (the ONLY path excluded from Cloudflare Access)
app.get('/cv/:token', async (c) => {
  const token = c.req.param('token');
  if (!token || token.length < 16) {
    return c.text('Not Found', 404);
  }
  const row = await c.env.DB.prepare(
    `SELECT id, label, filename, mime_type, pdf_blob, is_revoked FROM cvs WHERE share_token = ?`
  )
    .bind(token)
    .first<{
      id: string;
      label: string;
      filename: string;
      mime_type: string;
      pdf_blob: ArrayBuffer | number[];
      is_revoked: number;
    }>();

  if (!row || row.is_revoked) {
    return c.text('CV link not found or revoked', 404);
  }

  const isSelf = c.req.query('self') === '1';
  const isRaw = c.req.query('raw') === '1';
  const isDownload = c.req.query('download') === '1';
  const accept = c.req.header('accept') || '';
  const ua = (c.req.header('user-agent') || '').slice(0, 240);
  const isBot = !ua || BOT_UA_RE.test(ua) ? 1 : 0;

  const rangeHeader = c.req.header('range') || '';
  const rangeMatch = rangeHeader.match(/bytes=(\d+)-/i);
  const isContinuationRange = Boolean(rangeMatch && Number.parseInt(rangeMatch[1], 10) > 0);
  const shouldLogView = !isSelf && c.req.method !== 'HEAD' && !isContinuationRange;

  if (shouldLogView) {
    // Record view (with bot/preview detection & safe company_id lookup)
    const rawCompanyId = c.req.query('c')?.trim() || null;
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

  const safeFilename = row.filename.replace(/[^\w.\-\u0600-\u06ff]+/g, '_');

  // Render a lightweight HTML viewer with a sticky Download button for browser/QR opens
  const wantsViewer =
    c.req.method === 'GET' &&
    !isRaw &&
    !isDownload &&
    !isSelf &&
    !isBot &&
    accept.includes('text/html');

  if (wantsViewer) {
    const encodedToken = encodeURIComponent(token);
    const rawUrl = `/cv/${encodedToken}?raw=1&self=1`;
    const downloadUrl = `/cv/${encodedToken}?download=1&self=1`;
    const title = escapeHtml(row.label || row.filename || 'السيرة الذاتية — CV');
    const fileLabel = escapeHtml(row.filename || 'CV.pdf');

    const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${title}</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; height: 100%; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Tahoma, sans-serif; background: #f5f5f4; color: #1c1917; }
    @media (prefers-color-scheme: dark) {
      html, body { background: #0c0a09; color: #fafaf9; }
      header { background: #1c1917 !important; border-color: #292524 !important; }
      .btn-secondary { background: #292524 !important; color: #e7e5e4 !important; border-color: #44403c !important; }
      .sub { color: #a8a29e !important; }
    }
    .wrap { display: flex; flex-direction: column; height: 100dvh; }
    header {
      position: sticky; top: 0; z-index: 10;
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: max(10px, env(safe-area-inset-top)) 14px 10px;
      background: #ffffff; border-bottom: 1px solid #e7e5e4;
      box-shadow: 0 1px 4px rgba(0,0,0,0.06);
    }
    .meta { min-width: 0; flex: 1; }
    .title { font-size: 14px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sub { font-size: 11px; color: #78716c; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; direction: ltr; text-align: right; }
    .actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      min-height: 40px; padding: 0 14px; border-radius: 12px;
      font-size: 13px; font-weight: 700; text-decoration: none; cursor: pointer;
    }
    .btn-primary { background: #0f766e; color: #ffffff; border: 1px solid #0f766e; }
    .btn-primary:active { background: #115e59; }
    .btn-secondary { background: #f5f5f4; color: #1c1917; border: 1px solid #d6d3d1; }
    main { flex: 1; min-height: 0; position: relative; }
    iframe { width: 100%; height: 100%; border: 0; display: block; background: #e7e5e4; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="meta">
        <div class="title">${title}</div>
        <div class="sub">${fileLabel}</div>
      </div>
      <div class="actions">
        <a class="btn btn-secondary" href="${rawUrl}" target="_blank" rel="noopener">فتح</a>
        <a class="btn btn-primary" href="${downloadUrl}" download="${fileLabel}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
          <span>تحميل PDF</span>
        </a>
      </div>
    </header>
    <main>
      <iframe src="${rawUrl}#view=FitH" title="${title}"></iframe>
    </main>
  </div>
</body>
</html>`;

    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-cache',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  const bytes = row.pdf_blob instanceof ArrayBuffer ? new Uint8Array(row.pdf_blob) : new Uint8Array(row.pdf_blob);
  const disposition = isDownload ? 'attachment' : 'inline';

  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': row.mime_type || 'application/pdf',
      'Content-Disposition': `${disposition}; filename="${encodeURIComponent(safeFilename)}"`,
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
