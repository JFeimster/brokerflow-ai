import { randomBytes, randomUUID, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

// Ephemeral key, encrypted blobs, and an isolated temporary directory. A restart
// invalidates the key and sessions; this is not a production persistence layer.
export async function createLocalVault() {
  const base = join(process.env.LOCALAPPDATA || tmpdir(), 'DistilledConnect', 'vault');
  await mkdir(base, { recursive: true, mode: 0o700 });
  const resolvedBase = (await realpath(base)).toLowerCase();
  if (process.env.OneDrive && (resolvedBase === resolve(process.env.OneDrive).toLowerCase() || resolvedBase.startsWith(resolve(process.env.OneDrive).toLowerCase() + sep))) throw new Error('Vault must be outside OneDrive');
  const key = randomBytes(32), root = await mkdtemp(join(base, 'session-'));
  const entries = new Map(), revoked = new Set();
  let closed = false;
  const dimensions = ['organizationId','applicantId','sessionId','applicationId','providerId','productId'];
  const validScope = scope => scope && dimensions.every(k => typeof scope[k] === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(scope[k]));
  const sameScope = (a,b) => validScope(a) && validScope(b) && dimensions.every(k => a[k] === b[k]);
  const active = sessionId => !closed && !revoked.has(sessionId);
  async function put(sessionId, kind, data, metadata = {}, id = randomUUID()) {
    if (!active(sessionId) || !/^[a-f0-9-]{36}$/.test(id) || entries.has(id)) throw new Error('Vault write denied');
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
    await writeFile(join(root, id), Buffer.concat([iv, cipher.getAuthTag(), ciphertext]), { mode: 0o600, flag: 'wx' });
    if (!active(sessionId)) { await rm(join(root, id), { force: true }); throw new Error('Vault session revoked'); }
    entries.set(id, { sessionId, kind, metadata }); return id;
  }
  async function get(sessionId, id, kind) {
    const entry = entries.get(id); if (!active(sessionId) || !entry || entry.sessionId !== sessionId || entry.kind !== kind) return null;
    const data = await readFile(join(root, id));
    if (!active(sessionId) || entries.get(id) !== entry) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    return { bytes: Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]), metadata: entry.metadata };
  }
  return {
    async saveConnection(record) { return put(record.sessionId, 'connection', Buffer.from(JSON.stringify(record))); },
    async getConnection({ organizationId, sessionId, connectionRef }) { const value = await get(sessionId, connectionRef, 'connection'); const record = value && JSON.parse(value.bytes.toString()); return record && (organizationId === undefined || record.organizationId === organizationId) ? record : null; },
    async saveStatement(record) { const { bytes, sessionId, year, month, accountId } = record; return put(sessionId, 'statement', bytes, { year, month, accountId }); },
    getStatement: (sessionId, id) => get(sessionId, id, 'statement'),
    async saveDocument(record, bytes) {
      if (!validScope(record?.scope) || !Buffer.isBuffer(bytes) || bytes.length !== record.size || bytes.length > 10*1024*1024 || createHash('sha256').update(bytes).digest('hex') !== record.sha256) throw new Error('Invalid document record');
      return put(record.scope.sessionId, 'document', bytes, { record: structuredClone(record) }, record.id);
    },
    async getDocument(scope, id) {
      if (!validScope(scope) || !sameScope(entries.get(id)?.metadata?.record?.scope, scope)) return null;
      const value = await get(scope.sessionId, id, 'document');
      return value ? { bytes: value.bytes, record: structuredClone(value.metadata.record) } : null;
    },
    listDocuments(scope) {
      if (!validScope(scope) || !active(scope.sessionId)) return [];
      return [...entries.values()].filter(e => e.kind === 'document' && sameScope(e.metadata.record.scope, scope)).map(e => structuredClone(e.metadata.record));
    },
    replaceDocumentRecord(scope, expected, replacement) {
      const entry = entries.get(expected.id), current = entry?.metadata?.record;
      if (!validScope(scope) || !active(scope.sessionId) || entry?.kind !== 'document' || !sameScope(current?.scope,scope) || !sameScope(replacement?.scope,scope) || JSON.stringify(current) !== JSON.stringify(expected) || !['id','type','source','sha256','size','createdAt','providerStatementRef','reportedMonth'].every(k => current[k] === replacement[k])) throw new Error('Document update denied');
      if (current.source !== 'manual_synthetic' && current.accountRef !== replacement.accountRef) throw new Error('Document account mismatch');
      entry.metadata.record = structuredClone(replacement);
    },
    async clearSession(sessionId) { revoked.add(sessionId); for (const [id, entry] of entries) if (entry.sessionId === sessionId) { await rm(join(root, id), { force: true }); entries.delete(id); } },
    async close() { closed = true; key.fill(0); entries.clear(); await rm(root, { recursive: true, force: true }); },
  };
}
