// Keep existing callback URLs working while the providers migrate to the new hostname.
// This process never opens a database connection or starts scheduled jobs.
import http from 'node:http';
import https from 'node:https';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

const destination = 'signaltrue-backend-frankfurt.onrender.com';
const internalHeaders = ['x-st-client', 'x-st-time', 'x-st-proof'];
const hop = [
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection',
];

function filtered(headers) {
  const clean = { ...headers };
  const named = String(headers.connection || '').split(',').map(h => h.trim().toLowerCase());
  for (const name of [...hop, ...named, ...internalHeaders]) delete clean[name];
  return clean;
}

function proof(method, path, ip, stamp) {
  return createHmac('sha256', process.env.INTERNAL_SERVICE_TOKEN)
    .update(JSON.stringify(['legacy-ip-v1', method, path, ip, stamp])).digest('hex');
}

// Trust an original client address only when signed by our gateway.
// The address is used for rate limits. It never grants account access.
export function restoreClientAddress(req, res, next) {
  const [ip, stamp, signature] = internalHeaders.map(h => req.headers[h]);
  for (const h of internalHeaders) delete req.headers[h];
  if (typeof ip === 'string' && isIP(ip) && /^\d{13}$/.test(stamp) &&
      Math.abs(Date.now() - Number(stamp)) < 60000 && /^[a-f0-9]{64}$/.test(signature) &&
      process.env.INTERNAL_SERVICE_TOKEN &&
      timingSafeEqual(Buffer.from(signature), Buffer.from(proof(req.method, req.url, ip, stamp)))) {
    req.headers['x-forwarded-for'] = ip;
  }
  next();
}

export function createLegacyGateway() {
  if (!process.env.INTERNAL_SERVICE_TOKEN) throw new Error('Gateway signing key missing');
  if (process.env.SIGNALTRUE_DEPLOYMENT === 'active') throw new Error('Conflicting service roles');
  return http.createServer((req, res) => {
    if (!req.url.startsWith('/') || req.url.startsWith('//')) {
      res.writeHead(400).end();
      return;
    }
    const headers = filtered(req.headers);
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').at(-1).trim();
    for (const h of ['forwarded', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host',
      'x-real-ip', 'cf-connecting-ip', 'cf-ray', 'cf-visitor', 'cdn-loop']) delete headers[h];
    headers.host = destination;
    if (isIP(ip)) {
      const stamp = String(Date.now());
      headers['x-st-client'] = ip;
      headers['x-st-time'] = stamp;
      headers['x-st-proof'] = proof(req.method, req.url, ip, stamp);
    }
    // Never follow redirects or retry a request. Stream signed webhooks byte for byte.
    const fail = () => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { 'Cache-Control': 'no-store' }).end('Upstream unavailable');
    };
    let upstream;
    try {
      upstream = https.request({ hostname: destination, method: req.method, path: req.url, headers },
        response => {
          // The original deployment needs its own readiness probe while the
          // target is in standby. Never report a database connection in that state.
          if (req.method === 'GET' && req.url === '/api/health/ready' &&
              response.statusCode === 503 && response.headers['retry-after'] === '60') {
            response.resume();
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
              .end(JSON.stringify({ status: 'gateway-only', upstream: 'standby' }));
            return;
          }
          res.writeHead(response.statusCode, filtered(response.headers));
          response.on('error', fail);
          response.pipe(res);
        });
    } catch {
      fail();
      return;
    }
    upstream.on('error', fail);
    upstream.setTimeout(120000, () => upstream.destroy());
    req.on('error', () => upstream.destroy());
    res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
    req.pipe(upstream);
  });
}
