import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sandboxConfig } from '../lib/distilled-connect/config.js';
import { createConnectivityService } from '../lib/distilled-connect/service.js';
import { createPlaidSandboxAdapter } from '../lib/distilled-connect/plaid-adapter.js';

const session = { id: 'synthetic-session', organizationId: 'org-1', environment: 'sandbox', synthetic: true,
  status: 'active', expiresAt: '2099-01-01T00:00:00Z', consent: { status: 'granted', version: 'v1', purpose: 'application_completion', scope: 'statements' } };
const bytes = Buffer.from('%PDF-1.4\nsynthetic\n%%EOF');
const hash = createHash('sha256').update(bytes).digest('hex');
function fixture() {
  let downloads = 0;
  const provider = { createLinkToken: async () => 'link-sandbox-test', exchange: async () => ({ accessToken: 'secret', itemId: 'item' }),
    listStatements: async () => [{ account_id: 'a', statements: [1, 2, 3].map(month => ({ statement_id: String(month), year: 2026, month })) }],
    downloadStatement: async () => { downloads++; return { bytes, hash }; } };
  const vault = { saveConnection: async () => 'connection-ref', getConnection: async ({ organizationId, sessionId }) => organizationId === 'org-1' && sessionId === session.id ? { accessToken: 'secret' } : null,
    saveStatement: async ({ month }) => `document-${month}` };
  return { provider, vault, service: createConnectivityService({ provider, vault, authorize: async actor => actor === 'allowed' }), downloads: () => downloads };
}
test('configuration fails closed for production and missing opt-ins', () => {
  const env = { DISTILLED_CONNECT_ENABLED: 'true', DISTILLED_CONNECT_SYNTHETIC_ONLY: 'true', PLAID_ENV: 'sandbox', PLAID_CLIENT_ID: 'x', PLAID_SECRET: 'y' };
  assert.equal(sandboxConfig(env).clientId, 'x');
  assert.equal(typeof createPlaidSandboxAdapter(env).createLinkToken, 'function');
  for (const change of [{ PLAID_ENV: 'production' }, { VERCEL_ENV: 'production' }, { NODE_ENV: 'production' }, { DISTILLED_CONNECT_ENABLED: 'false' }, { DISTILLED_CONNECT_SYNTHETIC_ONLY: 'false' }]) assert.throws(() => sandboxConfig({ ...env, ...change }));
});
test('authorized synthetic session retrieves three distinct PDF references', async () => {
  const f = fixture();
  assert.equal(await f.service.createLink('allowed', session, { startDate: '2026-01-01', endDate: '2026-04-01' }), 'link-sandbox-test');
  assert.equal(await f.service.exchange('allowed', session, 'public-sandbox-fixture'), 'connection-ref');
  assert.deepEqual(await f.service.retrieveStatements('allowed', session, 'connection-ref', { monthlyStatements: 3, accountRef: 'a' }), ['document-3', 'document-2', 'document-1']);
  assert.equal(f.downloads(), 3);
});
test('denies unauthorized, expired, unconsented, nonsynthetic and production sessions before provider use', async () => {
  const f = fixture();
  for (const s of [{ ...session, synthetic: false }, { ...session, environment: 'production' }, { ...session, expiresAt: '2020-01-01' }, { ...session, consent: { ...session.consent, status: 'revoked' } }]) await assert.rejects(f.service.retrieveStatements('allowed', s, 'ref', { monthlyStatements: 3 }));
  await assert.rejects(f.service.retrieveStatements('wrong-actor', session, 'ref', { monthlyStatements: 3 }));
  await assert.rejects(f.service.exchange('allowed', session, 'public-production-token'));
  assert.equal(f.downloads(), 0);
});
test('rejects corrupted PDFs', async () => {
  const f = fixture(); f.provider.downloadStatement = async () => ({ bytes, hash: '0'.repeat(64) });
  await assert.rejects(f.service.retrieveStatements('allowed', session, 'ref', { monthlyStatements: 3, accountRef: 'a' }), /integrity/);
});
