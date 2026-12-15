// Explicit opt-in: actual network requests to Plaid Sandbox, never production.
// Tokens and synthetic PDFs remain in memory; do not print or write them.
import { randomUUID } from 'node:crypto';
import { createPlaidSandboxAdapter } from '../lib/distilled-connect/plaid-adapter.js';
import { createConnectivityService } from '../lib/distilled-connect/service.js';

const today = new Date();
const endDate = today.toISOString().slice(0, 10);
const startDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 6, 1)).toISOString().slice(0, 10);
let token;
let provider;
let step = 'configuration';
try {
  provider = createPlaidSandboxAdapter();
  const session = { id: randomUUID(), organizationId: 'synthetic-org', environment: 'sandbox', synthetic: true,
    status: 'active', expiresAt: new Date(Date.now() + 600000).toISOString(),
    consent: { status: 'granted', version: 'sandbox-fixture', purpose: 'application_completion', scope: 'statements' } };
  let connection;
  const saved = [];
  const vault = {
    async saveConnection(item) { connection = item; token = item.accessToken; return 'sandbox-connection'; },
    async getConnection(query) { return query.organizationId === session.organizationId && query.sessionId === session.id && query.connectionRef === 'sandbox-connection' ? connection : null; },
    async saveStatement({ year, month, bytes }) { saved.push({ year, month, size: bytes.length }); return `synthetic-statement-${saved.length}`; },
  };
  const service = createConnectivityService({ provider, vault, authorize: async (actor, candidate) => actor === 'sandbox-test' && candidate === session });
  step = 'sandbox fixture creation';
  const publicToken = await provider.createSandboxFixture({ startDate, endDate });
  console.log('Sandbox public token created.');
  step = 'public token exchange';
  await service.exchange('sandbox-test', session, publicToken);
  console.log('Sandbox token exchanged.');
  step = 'statement metadata';
  const accounts = await provider.listStatements(token);
  const candidates = accounts.map(account => {
    const statements = (account.statements || []).filter(s => Number.isInteger(s.year) && Number.isInteger(s.month) && s.month >= 1 && s.month <= 12 && typeof s.statement_id === 'string')
      .sort((a, b) => (b.year - a.year) || (b.month - a.month));
    const unique = [...new Map(statements.map(s => [`${s.year}-${s.month}`, s])).values()];
    let count = unique.length ? 1 : 0;
    while (count < Math.min(unique.length, 3) && (unique[count - 1].year * 12 + unique[count - 1].month) - (unique[count].year * 12 + unique[count].month) === 1) count++;
    return { account, statements, count };
  }).sort((a, b) => b.count - a.count);
  const candidate = candidates[0];
  if (!candidate || candidate.count === 0) throw new Error('no statement fixture');
  console.log(`Sandbox statement metadata: ${candidate.statements.length} entries on selected account.`);
  step = 'statement downloads and validation';
  await service.retrieveStatements('sandbox-test', session, 'sandbox-connection', { accountRef: candidate.account.account_id, monthlyStatements: candidate.count });
  console.log(`Sandbox PDFs validated: ${saved.length}; distinct periods: ${saved.map(x => `${x.year}-${String(x.month).padStart(2, '0')}`).join(', ')}.`);
  console.log('Validation: account association, distinct references, consecutive periods, PDF header, EOF marker and SHA-256 response checksum. Documents remained in memory.');
  if (saved.some(x => `${x.year}-${String(x.month).padStart(2, '0')}` < startDate.slice(0, 7) || `${x.year}-${String(x.month).padStart(2, '0')}` > endDate.slice(0, 7))) { console.error('A statement period is outside the requested window.'); process.exitCode = 1; }
  if (saved.length < 3) { console.error('Three consecutive monthly statements were not available in this fixture.'); process.exitCode = 1; }
} catch (error) {
  // Do not print SDK errors: they may contain request headers or sensitive data.
  const code = error?.response?.data?.error_code;
  console.error(`Sandbox test failed at ${step}${typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : ''}.`);
  process.exitCode = 1;
} finally {
  if (token && provider) {
    try { await provider.removeSandboxItem(token); console.log('Synthetic Sandbox Item removed.'); }
    catch { console.error('Sandbox Item cleanup failed; remove the synthetic Item in Sandbox Dashboard.'); process.exitCode = 1; }
  }
}
