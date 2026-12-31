# External media and withdrawal

Apply this rule whenever an app exports, renders, schedules, embeds or publishes a
copy of a ConnectWunder original. This includes edited reels, a Mux asset in a
different account and a post on a social network. **The receiving app must stop
delivery at its own destinations and verify the outcome.** Revoking access to
the library cannot reach bytes already transferred.

## Before export

- Check the deployed target and the exact approved release, media version,
  permitted channels, licence window, spending limits and owner consent.
  Follow [authentication](auth.md) and [server transport](data.md).
  Use the managed Beta media transfer only where explicitly enabled. The owner
  must grant the version's `export` action and repeat OAuth consent. Writing
  back an edited file requires the separate `result` action. Selection,
  playback and a successful transfer grant no right to publish.
- Keep the app's own destination account and publication approval separate.
  Verify byte count and SHA-256 before use. Never send a workspace bearer to
  that account or expose private storage, ticket or range URLs to viewers.
- Agree on how the authorized owner reports a withdrawal to this app, who
  handles failures, how often the app rechecks rights, and the maximum time
  to effective withdrawal, including outstanding tokens and caches. Provide
  an authenticated stop action even if the app loses source access. The
  managed pilot does not guarantee a revocation callback. Revalidate before
  every publication, including queued work, and periodically during delivery.
  If the source cannot be verified, suspend new distribution and investigate.
  An empty picker or a failed login alone cannot identify a global withdrawal.
- If the destination cannot enforce the required withdrawal window, withhold
  publication. Downloaded copies and bytes already buffered cannot be recalled.

## Keep a private publication ledger

Before contacting the destination, persist a generation with a fresh,
globally unique `bindingId` and a stable upload request ID. Record environment,
workspace, owning application and release, immutable source media ID and
version ID, channel, placement, rights deadline and provenance of derived
files. Store the verified destination provider, account, asset and independently
controllable publication ID. Record opaque IDs instead of URLs or credentials.
Index edited outputs and pending uploads by every originating version. Keep
the evidence needed for withdrawal even after an upgrade or loss of OAuth
access. Follow the application's retention policy.

For one export used in a mail and a thank-you page, issue two separately
controllable links or use two app-controlled gates to the same private asset.
A shared permanent public URL defeats individual withdrawal. Handle existing
shared targets as an explicit migration or review case.

## Withdrawal workflow

1. Authorize the operator and scope on the server. Atomically stop new links,
   embeds, scheduled jobs and retries for the affected uses. Record work for
   destination reconciliation in the same transaction. Fence late publication
   callbacks, including in-flight uploads whose outcome is still unknown.
2. For an individual withdrawal, keep unrelated delivery live. For a version
   withdrawal, include every affected account, use, derivative and release in
   this app. A withdrawal covering multiple versions must enumerate them all.
   Resolve incomplete uploads through their original request IDs first.
   If an approved ConnectWunder placement exists, an authorized `revoke`
   can stop that placement. External publication still needs its own stop.
3. Use the least destructive supported destination operation. Disable a
   specific link, unpublish the post or make the applicable exposure private.
   Never delete the library original or blanket-delete a shared destination
   asset. A separate deletion policy and authorization govern erasure.
4. Read back effective access in the same target account. Treat timeouts,
   missing permission, unknown IDs and expired logins as unresolved.
   Persist each result, timestamp and sanitized evidence reference. Retry
   transient failures with bounded backoff under the same operation key.
   Escalate ambiguous mappings, missing access and missed deadlines to the
   assigned owner. Never mark all uses stopped while one remains unverified.

## Server helper

[reconcileMediaTarget](../../../src/media-revocation.js) checks one publication.
[The synthetic example](../../../tests/media-revocation.test.mjs) exercises
two uses of one export. The following calls are local to the consumer app.

```js
import { reconcileMediaTarget } from '@connectwunder/app-kit/media-revocation';

const source = {
  environment: 'beta', workspaceId: 'sample-space', appId: 'example-app',
  mediaId: 'sample-video', versionId: 'sample-v1',
};
const request = { ...source, kind: 'use', useId: 'mail' };
// Persist a separate binding for the page, with its own targetId and bindingId.
const binding = {
  ...source, bindingId: 'sample-mail-generation', useIds: ['mail'],
  provider: 'example', accountId: 'sample-account', targetId: 'mail-link',
  exclusive: true,
};
const receipt = await reconcileMediaTarget(request, binding, adapter);
```

- Call under an exclusive per-publication lease using verified server records.
  For all uses of this version use `{ ...source, kind: 'version' }`. The scope
  must match the binding exactly. Use application-owned opaque identifiers
  of 1–128 letters, digits, underscores or hyphens. Keep the actual external
  identifiers in the protected mapping. Never reuse a binding after republishing.
  Set `exclusive` only when controlling this target cannot impact another
  source, version, app or account. List all uses sharing the control.
- Supply trusted `adapter.inspect(publication)` and
  `adapter.disable(publication, operationId)` functions with bounded timeouts
  and fixed provider endpoints. Bind each request to the intended target
  account, current generation and its authorized credentials. Recheck the
  lease and generation immediately before disabling. Reuse the operation ID
  for idempotency and prevent concurrent writes even if the provider has no
  idempotency support.
- The adapter must resolve and check the provider's authoritative account and
  target response. Return the verified `bindingId`, `provider`, `accountId`,
  `targetId` and `state` (`active`, `disabled` or `unknown`). For disabled
  delivery, include `lastAccessExpiresAt` in Unix milliseconds, taking the
  longest remaining access window. Use zero only if no usable link remains.
  Unknown expiry keeps the result pending. The helper reads before every
  write and verifies afterwards even if the write response was lost.
- `unaffected` excludes a different use. `review` requires manual resolution.
  `pending` requires follow-up, observing `checkAfter` if present.
  Only `verified` records confirmed closure for this binding. Re-read the
  full ledger before closing the withdrawal. The helper has no credentials,
  network transport, persistence or automatic subscriptions.
