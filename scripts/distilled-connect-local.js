import http from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createPlaidSandboxAdapter } from '../lib/distilled-connect/plaid-adapter.js';
import { createConnectivityService } from '../lib/distilled-connect/service.js';
import { createLocalVault } from '../lib/distilled-connect/local-vault.js';

const port = 4173, base = `http://127.0.0.1:${port}`, provider = createPlaidSandboxAdapter(), vault = await createLocalVault(), sessions = new Map();
const requiredStatements = Number(process.env.DISTILLED_CONNECT_REQUIRED_STATEMENTS || 3);
if (!Number.isInteger(requiredStatements) || requiredStatements < 1 || requiredStatements > 3) throw new Error('Invalid partner statement requirement');
const assets = new URL('../lib/distilled-connect/ui/', import.meta.url);
const service = createConnectivityService({ provider, vault, authorize: async (actor, session) => actor === session.id && sessions.get(session.cookie)?.id === session.id });
const content = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
const iso = d => d.toISOString().slice(0, 10);
function respond(res, status, data) { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(data)); }
async function readBody(req) { let raw = ''; for await (const c of req) { raw += c; if (raw.length > 10000) throw new Error('body'); } return JSON.parse(raw || '{}'); }
function sessionFor(req) { const cookie = /(?:^|; )dc_session=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1], s = sessions.get(cookie); return s && s.expiresAt > Date.now() && !s.revoked ? s : null; }
function publicStatus(s) { return { connected: !!s.ref, consent: !!s.consent, requirements: s.requirements, accounts: s.accounts || [], documents: s.documents || [] }; }
async function cleanup(s) { s.revoked = true; sessions.delete(s.cookie); try { if (s.ref) { const c = await vault.getConnection({ sessionId: s.id, connectionRef: s.ref }); if (c) await provider.removeSandboxItem(c.accessToken); } } finally { await vault.clearSession(s.id); } }
const server = http.createServer(async (req, res) => {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://cdn.plaid.com; frame-src https://cdn.plaid.com https://*.plaid.com; connect-src 'self' https://*.plaid.com; style-src 'self'; img-src 'self' data: https://*.plaid.com; base-uri 'none'; form-action 'self'");
  const url = new URL(req.url, base);
  if (req.headers.host !== `127.0.0.1:${port}`) return respond(res, 403, { error: 'Invalid host' });
  try {
    if (req.method === 'GET' && content[url.pathname]) { const [file, type] = content[url.pathname]; res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); return res.end(await readFile(new URL(file, assets))); }
    if (req.method === 'POST' && req.headers.origin !== base) return respond(res, 403, { error: 'Invalid origin' });
    if (req.method === 'POST' && url.pathname === '/api/session') {
      if (sessionFor(req)) return respond(res, 409, { error: 'Session already active' });
      const body = await readBody(req); if (body.consent !== true) return respond(res, 400, { error: 'Consent required' });
      const cookie = randomBytes(32).toString('hex'), id = randomUUID();
      const s = { id, cookie, organizationId: 'synthetic-org', synthetic: true, environment: 'sandbox', status: 'active', expiresAt: Date.now() + 30 * 60 * 1000,
        consent: { status: 'granted', version: 'sandbox-v1', purpose: 'application_completion', scope: 'statements' }, requirements: { monthlyStatements: requiredStatements, policy: 'completed' } };
      sessions.set(cookie, s); res.setHeader('Set-Cookie', `dc_session=${cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=1800`); return respond(res, 200, publicStatus(s));
    }
    const s = sessionFor(req); if (!s) return respond(res, 401, { error: 'Session expired or unavailable' });
    if (req.method === 'GET' && url.pathname === '/api/status') return respond(res, 200, publicStatus(s));
    if (req.method === 'POST' && url.pathname === '/api/link') {
      const now = new Date(), startDate = iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 8, 1))), endDate = iso(now);
      const token = await service.createLink(s.id, { ...s, expiresAt: new Date(s.expiresAt).toISOString() }, { startDate, endDate });
      return respond(res, 200, { linkToken: token });
    }
    if (req.method === 'POST' && url.pathname === '/api/exchange') {
      if (s.ref) return respond(res, 409, { error: 'Already connected' });
      const body = await readBody(req); const serviceSession = { ...s, expiresAt: new Date(s.expiresAt).toISOString() };
      s.ref = await service.exchange(s.id, serviceSession, body.publicToken); return respond(res, 200, { connected: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/accounts') {
      if (!s.ref) return respond(res, 409, { error: 'Connect an account first' });
      const c = await vault.getConnection({ sessionId: s.id, connectionRef: s.ref }); const accounts = await provider.listStatements(c.accessToken);
      s.rawAccounts = accounts; s.accounts = accounts.map(a => ({ ref: a.account_id, name: a.account_name, mask: a.account_mask, periods: (a.statements || []).map(p => ({year:p.year,month:p.month})) }));
      return respond(res, 200, { accounts: s.accounts });
    }
    if (req.method === 'POST' && url.pathname === '/api/retrieve') {
      const body = await readBody(req); if (!s.ref || !s.accounts?.some(a => a.ref === body.accountRef)) return respond(res, 403, { error: 'Account unavailable' });
      if (!['available','completed'].includes(body.policy)) return respond(res, 400, { error: 'Select a statement policy' });
      const source = s.rawAccounts.find(a => a.account_id === body.accountRef), cutoff = new Date().toISOString().slice(0, 7);
      const filtered = source.statements.filter(x => body.policy === 'available' || `${x.year}-${String(x.month).padStart(2,'0')}` < cutoff);
      // Service selection and integrity checks are reused with an account-scoped view.
      const scoped = createConnectivityService({ provider: { ...provider, listStatements: async () => [{ ...source, statements: filtered }] }, vault,
        authorize: async (actor, candidate) => actor === s.id && candidate.cookie === s.cookie && sessions.get(s.cookie) === s });
      const refs = await scoped.retrieveStatements(s.id, { ...s, expiresAt: new Date(s.expiresAt).toISOString() }, s.ref, { accountRef: body.accountRef, monthlyStatements: s.requirements.monthlyStatements });
      s.documents = await Promise.all(refs.map(async ref => { const entry = await vault.getStatement(s.id, ref); return { ref, year: entry.metadata.year, month: entry.metadata.month }; }));
      s.requirements.policy = body.policy; return respond(res, 200, { documents: s.documents });
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/document/')) {
      const id = url.pathname.slice('/api/document/'.length); if (!s.documents?.some(d => d.ref === id)) return respond(res, 404, { error: 'Document unavailable' });
      const doc = await vault.getStatement(s.id, id); if (!doc) return respond(res, 404, { error: 'Document unavailable' });
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="sandbox-statement-${doc.metadata.year}-${String(doc.metadata.month).padStart(2,'0')}.pdf"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); return res.end(doc.bytes);
    }
    if (req.method === 'POST' && url.pathname === '/api/update') { if (!s.ref) return respond(res, 409, { error: 'No connection' }); const c = await vault.getConnection({ sessionId: s.id, connectionRef: s.ref }); return respond(res, 200, { linkToken: await provider.createUpdateToken({ subjectId: s.id, accessToken: c.accessToken }) }); }
    if (req.method === 'POST' && url.pathname === '/api/disconnect') { await cleanup(s); res.setHeader('Set-Cookie', 'dc_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'); return respond(res, 200, { disconnected: true }); }
    return respond(res, 404, { error: 'Not found' });
  } catch { return respond(res, 503, { error: 'Unable to complete this step. Try again or use the manual-document fallback.' }); }
});
const interval = setInterval(async () => { for (const s of sessions.values()) if (s.expiresAt <= Date.now()) { try { await cleanup(s); } catch { await vault.clearSession(s.id); sessions.delete(s.cookie); } } }, 60000); interval.unref();
server.listen(port, '127.0.0.1', () => console.log(`Distilled Connect Sandbox: ${base}`));
async function shutdown() { clearInterval(interval); for (const s of sessions.values()) { try { await cleanup(s); } catch {} } await vault.close(); server.close(); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
