import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalVault } from '../lib/distilled-connect/local-vault.js';

test('local vault isolates connection and document references by applicant session and clears revoked session', async () => {
  const vault = await createLocalVault();
  try {
    const ref = await vault.saveConnection({ sessionId: 'one', organizationId: 'org', accessToken: 'synthetic', itemId: 'item' });
    const pdf = await vault.saveStatement({ sessionId: 'one', bytes: Buffer.from('synthetic'), year: 2026, month: 1, accountId: 'account' });
    assert.equal(await vault.getConnection({ sessionId: 'two', connectionRef: ref }), null);
    assert.equal(await vault.getStatement('two', pdf), null);
    assert.equal((await vault.getStatement('one', pdf)).bytes.toString(), 'synthetic');
    await vault.clearSession('one');
    assert.equal(await vault.getStatement('one', pdf), null);
    assert.equal(await vault.getConnection({ sessionId: 'one', connectionRef: ref }), null);
  } finally { await vault.close(); }
});
