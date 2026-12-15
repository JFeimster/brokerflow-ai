import { createHash, timingSafeEqual } from 'node:crypto';
import { createAcquisitionService } from './acquisition-service.js';

// Both authorization and encrypted storage are supplied by a trusted server.
// No HTTP route is provided until applicant identity binding is available.
export function createConnectivityService({ provider, authorize, vault, documentAcquisition }) {
  if (!provider || typeof authorize !== 'function' || !vault) throw new Error('Dependencies required');
  async function access(actor, session, operation) {
    if (!session || session.environment !== 'sandbox' || session.synthetic !== true ||
        session.status !== 'active' || Date.parse(session.expiresAt) <= Date.now() ||
        !Number.isFinite(Date.parse(session.expiresAt)) || session.consent?.status !== 'granted' ||
        session.consent?.purpose !== 'application_completion' || !session.consent?.version ||
        session.consent?.scope !== 'statements' || !await authorize(actor, session, operation)) {
      throw new Error('Access denied');
    }
  }
  return {
    ...(documentAcquisition ? { acquisition: createAcquisitionService({ ...documentAcquisition, provider, vault, access }) } : {}),
    async createLink(actor, session, window) {
      await access(actor, session, 'link');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(window?.startDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(window?.endDate || '') || window.startDate > window.endDate) throw new Error('Invalid statement window');
      return provider.createLinkToken({ subjectId: session.id, ...window });
    },
    async exchange(actor, session, publicToken) {
      await access(actor, session, 'exchange');
      if (typeof publicToken !== 'string' || !publicToken.startsWith('public-sandbox-')) throw new Error('Sandbox token required');
      const item = await provider.exchange(publicToken);
      // The vault must persist atomically and encrypt secrets; it returns only an opaque reference.
      return vault.saveConnection({ organizationId: session.organizationId, sessionId: session.id, ...item });
    },
    async retrieveStatements(actor, session, connectionRef, requirements) {
      await access(actor, session, 'statements');
      if (!Number.isInteger(requirements?.monthlyStatements) || requirements.monthlyStatements < 1 || requirements.monthlyStatements > 3) throw new Error('Invalid document requirement');
      const connection = await vault.getConnection({ organizationId: session.organizationId, sessionId: session.id, connectionRef });
      if (!connection) throw new Error('Connection unavailable');
      const accounts = await provider.listStatements(connection.accessToken);
      if (typeof requirements.accountRef !== 'string' || !requirements.accountRef) throw new Error('Account selection required');
      const account = accounts.find(a => a.account_id === requirements.accountRef);
      if (!account) throw new Error('Account unavailable');
      const statements = (account.statements || []).filter(s => Number.isInteger(s.year) && Number.isInteger(s.month) && s.month >= 1 && s.month <= 12 && typeof s.statement_id === 'string').map(s => ({ ...s, accountId: account.account_id }))
        .sort((a, b) => (b.year - a.year) || (b.month - a.month));
      const unique = new Map();
      for (const s of statements) { const key = `${s.year}-${s.month}`; if (!unique.has(key)) unique.set(key, s); }
      const selected = [...unique.values()].slice(0, requirements.monthlyStatements);
      if (selected.length !== requirements.monthlyStatements) throw new Error('Requested statement months unavailable');
      if (new Set(selected.map(s => s.statement_id)).size !== selected.length) throw new Error('Duplicate statement references');
      if (selected.some((s, i) => i && (selected[i - 1].year * 12 + selected[i - 1].month) - (s.year * 12 + s.month) !== 1)) throw new Error('Statement months are not consecutive');
      const references = [];
      for (const statement of selected) {
        const pdf = await provider.downloadStatement(connection.accessToken, statement.statement_id);
        const actual = createHash('sha256').update(pdf.bytes).digest('hex');
        const expected = typeof pdf.hash === 'string' ? pdf.hash.toLowerCase() : '';
        if (!/^[a-f0-9]{64}$/.test(expected) || !timingSafeEqual(Buffer.from(actual), Buffer.from(expected)) || pdf.bytes.subarray(0, 5).toString() !== '%PDF-' || !pdf.bytes.subarray(-1024).toString('latin1').includes('%%EOF')) throw new Error('Statement integrity check failed');
        references.push(await vault.saveStatement({ organizationId: session.organizationId, sessionId: session.id,
          connectionRef, accountId: statement.accountId, year: statement.year, month: statement.month, bytes: pdf.bytes }));
      }
      return references;
    },
  };
}
