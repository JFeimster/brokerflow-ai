import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from 'node:crypto';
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
  const entries = new Map();
  async function put(sessionId, kind, data, metadata = {}) {
    const id = randomUUID(), iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
    await writeFile(join(root, id), Buffer.concat([iv, cipher.getAuthTag(), ciphertext]), { mode: 0o600, flag: 'wx' });
    entries.set(id, { sessionId, kind, metadata }); return id;
  }
  async function get(sessionId, id, kind) {
    const entry = entries.get(id); if (!entry || entry.sessionId !== sessionId || entry.kind !== kind) return null;
    const data = await readFile(join(root, id)), decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    return { bytes: Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]), metadata: entry.metadata };
  }
  return {
    async saveConnection(record) { return put(record.sessionId, 'connection', Buffer.from(JSON.stringify(record))); },
    async getConnection({ sessionId, connectionRef }) { const value = await get(sessionId, connectionRef, 'connection'); return value && JSON.parse(value.bytes.toString()); },
    async saveStatement(record) { const { bytes, sessionId, year, month, accountId } = record; return put(sessionId, 'statement', bytes, { year, month, accountId }); },
    getStatement: (sessionId, id) => get(sessionId, id, 'statement'),
    async clearSession(sessionId) { for (const [id, entry] of entries) if (entry.sessionId === sessionId) { await rm(join(root, id), { force: true }); entries.delete(id); } },
    async close() { key.fill(0); entries.clear(); await rm(root, { recursive: true, force: true }); },
  };
}
