import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileMediaTarget as reconcile } from '@connectwunder/app-kit/media-revocation';

const source = {
  environment: 'beta', workspaceId: 'sample-space', appId: 'example-app',
  mediaId: 'sample-video', versionId: 'sample-v1',
};
const binding = {
  ...source, provider: 'example', accountId: 'account', bindingId: 'publication-mail',
  targetId: 'mail-link', useIds: ['mail'], exclusive: true,
};
const version = { ...source, kind: 'version' };
const mail = { ...source, kind: 'use', useId: 'mail' };

test('one export, independent mail and page, then a version withdrawal and a replay', async () => {
  const page = { ...binding, bindingId: 'publication-page', targetId: 'thank-you', useIds: ['page'] };
  const live = new Set(['mail-link', 'thank-you']);
  const attempts = [];
  const adapter = {
    inspect: publication => ({
      ...publication, state: live.has(publication.targetId) ? 'active' : 'disabled', lastAccessExpiresAt: 0,
    }),
    disable: ({ targetId }, key) => {
      attempts.push(key);
      live.delete(targetId);
      throw new Error('simulated lost response');
    },
  };
  assert.equal((await reconcile(mail, binding, adapter)).status, 'verified');
  assert.equal((await reconcile(mail, page, adapter)).status, 'unaffected');
  assert.deepEqual([...live], ['thank-you']);
  for (const row of [page, binding, page]) {
    const receipt = await reconcile(version, row, adapter);
    assert.equal(receipt.status, 'verified');
    assert.ok(receipt.verifiedAt > 0);
  }
  assert.equal(live.size, 0);
  assert.deepEqual(attempts, ['withdraw-publication-mail', 'withdraw-publication-page']);
});

test('invalid scopes and shared publications cannot stop unrelated delivery', async () => {
  let reads = 0;
  const adapter = { inspect() { reads++; } };
  for (const field of Object.keys(source)) {
    await assert.rejects(reconcile({ ...version, [field]: 'other' }, binding, adapter), /scope/);
  }
  for (const req of [source, { ...source, kind: 'use' }, { ...version, useId: 'mail' }]) {
    await assert.rejects(reconcile(req, binding, adapter), /scope/);
  }
  for (const useIds of [[], ['a', 'a'], [''], new Array(1)]) {
    await assert.rejects(reconcile(mail, { ...binding, useIds }, adapter), /binding/);
  }
  const shared = { ...binding, useIds: ['mail', 'page'] };
  assert.equal((await reconcile(mail, shared, adapter)).status, 'review');
  for (const exclusive of [false, undefined]) {
    assert.equal((await reconcile(version, { ...binding, exclusive }, adapter)).status, 'review');
  }
  assert.equal(reads, 0);
});

test('uncertain reads, stale generations and outstanding links cannot prove withdrawal', async () => {
  let calls = 0;
  const disabled = { ...binding, state: 'disabled' };
  const later = Date.now() + 60000;
  for (const [observed, reason] of [
    [null, 'unverified_target'],
    [{ ...disabled, bindingId: 'old', lastAccessExpiresAt: 0 }, 'unverified_target'],
    [{ ...disabled, accountId: 'other', lastAccessExpiresAt: 0 }, 'unverified_target'],
    [{ ...disabled, provider: 'other', state: 'active' }, 'unverified_target'],
    [{ ...disabled, targetId: 'other', state: 'active' }, 'unverified_target'],
    [{ ...binding, state: 'forbidden' }, 'unknown'],
    [disabled, 'expiry_unknown'],
    [{ ...disabled, lastAccessExpiresAt: later }, 'links_outstanding'],
    [new Error('private diagnostic'), 'unknown'],
  ]) {
    const result = await reconcile(version, binding, {
      inspect() {
        if (observed instanceof Error) throw observed;
        return observed;
      },
      disable() { calls++; },
    });
    assert.equal(result.status, 'pending');
    assert.equal(result.reason, reason);
    if (reason === 'links_outstanding') assert.equal(result.checkAfter, later);
    assert.ok(!JSON.stringify(result).includes('private diagnostic'));
  }
  assert.equal(calls, 0);
});

test('only a fresh active observation permits retry with the same key', async () => {
  const calls = [];
  const adapter = {
    inspect(publication) {
      calls.push('read');
      return { ...publication, state: 'active' };
    },
    disable(publication, key) {
      calls.push(key);
      throw new Error('timeout');
    },
  };
  for (const request of [mail, version]) {
    assert.equal((await reconcile(request, binding, adapter)).reason, 'still_active');
  }
  assert.deepEqual(calls, ['read', 'withdraw-publication-mail', 'read', 'read', 'withdraw-publication-mail', 'read']);
});
