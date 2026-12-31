// Server-side, one immutable publication generation under an app-owned lease.
// The caller authenticates withdrawal requests, closes local delivery and
// supplies a trusted destination adapter. No provider credentials live here.
const scope = ['environment', 'workspaceId', 'appId', 'mediaId', 'versionId'];
const target = ['bindingId', 'provider', 'accountId', 'targetId'];
const opaqueId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

export async function reconcileMediaTarget(request, binding, adapter) {
  if (!scope.every(key => opaqueId(request?.[key]) && request[key] === binding?.[key])) {
    throw new Error('Invalid media source scope');
  }
  const single = request.kind === 'use';
  if (!(single ? opaqueId(request.useId) : request.kind === 'version' && !Object.hasOwn(request, 'useId'))) {
    throw new Error('Explicit withdrawal scope required');
  }
  const uses = binding.useIds;
  if (!target.every(key => opaqueId(binding[key])) || !Array.isArray(uses) || !uses.length ||
      !Array.from(uses).every(opaqueId) || new Set(uses).size !== uses.length) {
    throw new Error('Invalid publication binding');
  }
  const bindingId = binding.bindingId;
  if (single && !uses.includes(request.useId)) return { bindingId, status: 'unaffected' };
  // A target must belong exclusively to this source version in this app.
  // A single-use request must also have independent delivery control.
  if (binding.exclusive !== true || (single && uses.length !== 1)) {
    return { bindingId, status: 'review', reason: 'shared_target' };
  }
  const publication = Object.freeze(Object.fromEntries([...scope, ...target].map(key => [key, binding[key]])));
  const operationId = 'withdraw-' + bindingId;
  const pending = { bindingId, operationId, status: 'pending' };

  async function inspect() {
    try {
      const observed = await adapter.inspect(publication);
      if (!target.every(key => observed?.[key] === publication[key])) {
        return { ...pending, reason: 'unverified_target' };
      }
      if (observed.state === 'active') return { ...pending, reason: 'still_active' };
      if (observed.state === 'disabled') {
        const until = observed.lastAccessExpiresAt;
        if (!Number.isSafeInteger(until) || until < 0) return { ...pending, reason: 'expiry_unknown' };
        const verifiedAt = Date.now();
        if (until > verifiedAt) return { ...pending, reason: 'links_outstanding', checkAfter: until };
        return { bindingId, operationId, status: 'verified', verifiedAt };
      }
    } catch {
      // Provider error details may contain secrets or customer data.
    }
    return { ...pending, reason: 'unknown' };
  }

  const before = await inspect();
  if (before.reason !== 'still_active') return before;
  try {
    await adapter.disable(publication, operationId);
  } catch {
    // A lost response may still mean success. Verify the same target.
  }
  return inspect();
}
