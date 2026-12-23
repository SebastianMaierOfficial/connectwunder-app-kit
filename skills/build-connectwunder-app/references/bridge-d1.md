# Reel metrics on Sites and Cloudflare Workers

Use the Web API adapter in [bridge-d1.js](../../../src/bridge-d1.js) on a Worker. The Node adapter in [the general guide](bridge.md) needs node:sqlite and a persistent filesystem. Keep that adapter out of the Worker bundle.

1. Add [bridge-d1.sql](../../../src/bridge-d1.sql) as a new schema migration to the application's existing D1 database. Use the host's schema tooling. Do not run DDL from a request or change applied migrations.
2. Keep the app's registered OAuth client, issuer, application ID, workspace and canonical resource. Obtain a fresh apps.identity.read token inside the signed-in app server. Require explicit user authorization to enroll and check CSRF on mutations. Restrict allowUser to the actual authorized users. Use the canonical HTTPS origin from trusted deployment configuration.
3. Mount a dedicated POST machine handler at the configured endpoint. Keep user-session redirects away from this single endpoint. Its device credential is different from human OAuth. Reject browser origins, unbounded bodies, redirects and logs of request data. If the host strips Authorization or requires a separate interactive login, stop and verify routing before pairing.
4. Configure the Worker with its D1 binding and verified server configuration. Example application route below.

```js
import {createReelBridge} from './src/bridge-d1.js';
const bridge = createReelBridge({
  db: env.DB, resource: config.resource, appId: config.appId,
  allowDevice: ({device, appId, workspaceId}) => checkDeviceOwnerNow(device, appId, workspaceId),
  workspaceId: config.workspaceId, allowUser: id => canUseBridge(id),
  endpoint: new URL('/api/bridge/device', config.appOrigin).href
});
// At the exact POST endpoint above:
return bridge.handle(request);
```

With a verified application session, issue the private attachment once with `await bridge.enroll(accessToken)`. Store only its device ID in the user record. Return the JSON directly as a no-store attachment. Never place the device secret in a URL. Import it on the Mac and remove the file after import.

```js
const id = await bridge.submit(accessToken, device, {
  requestId: crypto.randomUUID(),
  url: 'https://www.instagram.com/nasa/reel/Dg745GERLp5/'
});
const state = await bridge.status(accessToken, device, id);
```

Accept a canonical Reel URL with no tracking parameters. Keep requestId stable for retries. Poll every few seconds. On finished check result.status and display the observed time and available display strings. Null is unknown. Do not attribute authorship from a profile path. Do not infer exact integers from abbreviated public metrics. On needs_input show the reason and require an explicit retry. The device may only receive public Reel reads. No model, login data or original document is required for this adapter.

Use `await bridge.revoke(accessToken, device)` to revoke and `await bridge.purge()` to remove up to 100 expired rows per call. Jobs expire after 15 minutes by default. Set jobTtlMs between 30000 and 900000 milliseconds on the server. Rate-limit the app and machine routes. Test live permission loss separately before production use.

Run `node --test tests/bridge-d1.test.mjs` on Node 22.13+ for a local compatibility check. The test uses the actual SQL with a SQLite-backed D1-shaped adapter. Confirm the same test with the host's D1 binding and real OAuth before claiming hosted acceptance. No changes to the deployed Site are made by importing this kit.

## Continued access

Both adapters require an allowDevice callback in addition to allowUser. Before handing the grant to the user, bind its opaque device ID to the verified principal in your server-side authorization store. Match app, workspace and current device owner. Check current workspace membership, live application access and your own device policy on every call. Return true only while all remain valid. Deny missing, stale, revoked or unreachable records. Do not store the bearer credential or a user's OAuth token in the mapping. The machine credential alone cannot satisfy this check. The Node adapter checks again after a planning response. A lost permission blocks the next checkpoint and delivery. It cannot recall a completed browser action. A device receiving a denial pauses. Review its status before resuming. Test loss of permission between claim and result with real workspace membership before production.

## Social-Ideen production example

From Settings, open ConnectWunder Bridge as the original workspace owner. Download the private pairing file once. In the installed Mac app, import the file, verify the exact Site host and the production endpoint, confirm the Instagram-only read permission and start jobs. Remove the downloaded file after import. Leave the settings view open during the read. The Mac may run with its panel hidden. Verify “Mac erreichbar”, use “Beispiel einsetzen” and “Kennzahlen abrufen”, then check the observation time and display strings. Relaunch the Mac app and repeat. An abbreviated value may change over time. No model or Instagram account was needed in the December 2026 production test.

The Site mounts the following application-specific routes.

- GET /api/settings/bridge/info for the signed-in owner's device status.
- POST /api/settings/bridge/enroll, /submit, /status and /revoke under that same settings prefix. Verify the application origin and the fresh OAuth identity, role, workspace and app for each request. Do not expose a client token to page scripts.
- POST /api/bridge/prod/device or /api/bridge/beta/device for the Mac. Pin each environment separately. Only send the opaque device credential to its configured endpoint.

The application adds last-seen and last-authorization timestamps to its device records and a unique index on active owner and scope. Set jobTtlMs to 120000 for this flow. Renew authorization from a successful owner submit or status check. Social-Ideen allows 45 seconds between user checks, so losing the session may leave up to 45 seconds of execution. When a known active device is idle without current authorization, allowDevice may return the literal string 'idle' for a claim. That response yields an empty queue, including when jobs are waiting. It never authorizes a checkpoint or result. For unknown or revoked devices always return false. Revoke on the server before disconnecting locally. Confirm denial on the next device poll. Test role changes with a dedicated workspace account.

For an on-demand, application-independent check of a protected page in the paired browser, see [Website sessions](bridge-sessions.md). Include the adjacent src/bridge-session.mjs module when copying either adapter. A public page or device heartbeat cannot establish authentication.

For multiple accounts on one site, see [separate browser profiles](bridge-profiles.md). Bind the approved profile to the account before dispatch.
