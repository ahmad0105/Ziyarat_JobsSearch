import type { Context, Next } from 'hono';

export interface WorkerEnv {
  DB: D1Database;
  APP_ENV?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ALLOWED_EMAIL?: string;
  GOOGLE_PLACES_API_KEY?: string;
  GEMINI_API_KEY?: string;
}

interface JwkKey extends JsonWebKey {
  kid?: string;
}

let cachedKeys: { fetchedAt: number; keys: JwkKey[] } | null = null;
const JWKS_TTL_MS = 5 * 60 * 1000;

function base64UrlToUint8Array(b64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const b64 = (b64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const buf = new ArrayBuffer(raw.length);
  const arr = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

async function getJwks(teamDomain: string, forceRefresh = false): Promise<JwkKey[]> {
  const now = Date.now();
  if (!forceRefresh && cachedKeys && now - cachedKeys.fetchedAt < JWKS_TTL_MS) {
    return cachedKeys.keys;
  }
  const url = `https://${teamDomain.replace(/^https?:\/\//, '').replace(/\/$/, '')}/cdn-cgi/access/certs`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch Cloudflare Access JWKS (${res.status})`);
  const data = (await res.json()) as { keys?: JwkKey[] };
  const keys = data.keys ?? [];
  cachedKeys = { fetchedAt: now, keys };
  return keys;
}

function getCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

async function verifyAccessJwt(
  token: string,
  teamDomain: string,
  expectedAud: string,
  allowedEmail?: string
): Promise<{ email: string }> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed JWT');
  const [headerB64, payloadB64, sigB64] = parts;

  const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(headerB64))) as {
    kid?: string;
    alg?: string;
  };
  const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64))) as {
    aud?: string | string[];
    exp?: number;
    email?: string;
  };

  if (header.alg !== 'RS256') throw new Error('Unsupported JWT algorithm');
  const audList = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audList.includes(expectedAud)) throw new Error('Invalid JWT audience');
  if (!payload.exp || payload.exp * 1000 < Date.now()) throw new Error('JWT expired');

  let keys = await getJwks(teamDomain);
  let jwk = header.kid ? keys.find((k) => k.kid === header.kid) : keys[0];
  if (!jwk && header.kid) {
    keys = await getJwks(teamDomain, true);
    jwk = keys.find((k) => k.kid === header.kid) ?? keys[0];
  }
  if (!jwk) throw new Error('No matching JWK found');

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify']
  );

  const data = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const sig = base64UrlToUint8Array(sigB64);
  const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, sig, data);
  if (!valid) throw new Error('Invalid JWT signature');

  const email = (payload.email ?? '').toLowerCase().trim();
  if (allowedEmail && email !== allowedEmail.toLowerCase().trim()) {
    throw new Error('Email not authorized');
  }
  return { email };
}

export async function accessAuthMiddleware(c: Context<{ Bindings: WorkerEnv }>, next: Next) {
  const path = new URL(c.req.url).pathname;

  // Public paths: ONLY revocable CV links and health check
  if (path.startsWith('/cv/') || path === '/api/health') {
    return next();
  }

  // Only enforce on /api/* (SPA assets are protected at edge by Cloudflare Access policy)
  if (!path.startsWith('/api/')) {
    return next();
  }

  const { CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD, ALLOWED_EMAIL } = c.env;

  // Local dev mode when Access env vars are not configured
  if (!CF_ACCESS_TEAM_DOMAIN || !CF_ACCESS_AUD) {
    const host = new URL(c.req.url).hostname;
    if (host === 'localhost' || host === '127.0.0.1' || c.env.APP_ENV === 'development') {
      return next();
    }
    return c.json(
      { error: 'Cloudflare Access is not configured on this deployment (missing CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD).' },
      503
    );
  }

  const token =
    c.req.header('Cf-Access-Jwt-Assertion') ||
    getCookie(c.req.header('Cookie'), 'CF_Authorization');

  if (!token) {
    return c.json({ error: 'Unauthorized: missing Cloudflare Access token' }, 401);
  }

  try {
    await verifyAccessJwt(token, CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD, ALLOWED_EMAIL);
    return next();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unauthorized';
    return c.json({ error: `Access denied: ${msg}` }, msg === 'Email not authorized' ? 403 : 401);
  }
}
