# ConnectWunder Bridge · local preview

Use this adapter when a signed-in application needs the browser on a paired Mac. The App Kit includes a Node.js server adapter. There is no Bridge route assumed on ConnectWunder core. The host owns its durable job store, authenticated application routes, consent, and any model spend. This preview is a single-process deployment using Node.js 22.13+ with a private persistent SQLite volume. Do not put that database in an ephemeral serverless instance.

## Server setup

Read [server authentication](auth.md) first. Use the exact application registration resource, app ID and workspace ID. Obtain an access token with apps.identity.read via the app's server session. Never accept an identity or a token from a URL. Authorize the user in your own app as well. Example for a server module, with paths relative to the kit root:

```js
import {createBridge} from './src/bridge.js';
import {responsesPlanner} from './src/bridge-planner.js';
const bridge = createBridge({
  file: configuration.privateDatabase,
  resource: configuration.resource,
  workspaceId: configuration.workspaceId,
  appId: configuration.appId,
  endpoint: configuration.publicMachineUrl,
  allowDevice: ({device, appId, workspaceId}) => grants.checkDeviceOwnerNow(device, appId, workspaceId),
  allowUser: userId => grants.canRunBrowserJobs(userId),
  // Omit planner if prompts are disabled. Reserve costs before every invocation.
  planner: responsesPlanner({model: configuration.approvedModel, create: guardedResponses})
});
```

Route POST requests at the exact configured HTTPS URL to `bridge.handle(request)`. Preserve the original Authorization header and stream. Reject cross-origin requests, redirects and payloads above 8 MB at ingress. Apply rate limits. The machine route never accepts a browser session. Keep the following calls in your signed-in BFF, behind your access checks and CSRF protection. A runtime user cannot choose credentials, the model, policy or callback destinations.

## Enrol a Mac

Use a fresh session, require explicit local owner approval and serve the following as a private JSON attachment with Cache-Control no-store. Each file contains a device bearer credential. Do not log, sync or send the file by chat. Delete the file after import. Keep device ID with the issuing user's account.

```js
const grant = await bridge.enroll(accessToken);
const connection = {...grant, origins:['https://www.instagram.com'],
  outputs:['reel'], share:false, allowPost:false};
```

On the Mac install Chrome and open ConnectWunder Bridge. Choose **App hinzufügen**. Check the app, workspace, receiver, permitted origins, outputs and data sharing. The app starts paused. Open Chrome for manual login or installing extensions. Return it with **Zurückgeben** and select **Aufträge starten**. The device initiates outbound connections. No debugging port or remote inbound listener is needed. Use a different profile and enrollment for unrelated data owners. Starting with Bridge 0.1.12, **Meine Apps** manages several paired apps with separate profiles. The first connection keeps its existing profile. For upgrades use **Erweiterung prüfen** in the existing connection.

## Reproducible smoke

```js
const id = await bridge.submit(accessToken, grant.device, {
  requestId: crypto.randomUUID(), task:'Read the public Reel metrics',
  url:'https://www.instagram.com/nasa/reel/Dg745GERLp5/', output:'reel'
});
const state = await bridge.status(accessToken, grant.device, id);
```

Poll with a fresh valid session every few seconds until finished or expired. Queued means no worker claimed the request. Running permits one device lease. Finished carries result.status equal to ok, needs_input or failed. Check result.data.id, observed time, and at least one available public field. Counts are display strings or null. Never turn a missing count into zero. Results expire after 15 minutes. Schedule bridge.purge() within the host's maintenance cycle. Reuse the same requestId after a lost submit reply. A different payload with that ID must fail. Never automatically submit a new ID for an ambiguous action. Revoke using await bridge.revoke(accessToken, device) and remove the local binding. Stale and cross-user access must then fail.

## Outputs and boundaries

- reel reads public Instagram metadata without sending page text to a model. Login challenges stop the job.
- pdf requires args.reference, args.amount as a decimal string, args.currency and optionally args.sha256. The local browser checks a unique matching row and downloads an original PDF up to 5 MB. The result contains base64 data.pdf and data.sha256. Verify the digest, issuer, recipient, invoice number, amount, date and uniqueness in the receiving app. Never file based on a successful download alone.
- read accepts a natural-language task and needs a planner for unknown pages. With local share permission the device sends bounded page labels to the host. Use only approved non-sensitive sites. Scrubbing cannot guarantee removal of personal data. The optional Responses adapter expects create(payload, context) to enforce the workspace budget and return a Responses object. Each turn is single use. Cached local steps can skip planning when the structure still matches. Validate the answer for your domain.
- [skill](bridge-skills.md) runs a locally imported, signed browser script with bounded data parameters. Requires Mac version 0.1.2 or newer.
- No executable source is accepted in job fields. Browser-side operations run in the installed worker. Unattended logins through a vault, unrestricted scripting, multi-device failover and payment actions are outside this preview.

## Validation

Run `node --test tests/bridge.test.mjs` on Node 22.13+. The fixtures use synthetic identities and a simulated model. For integration acceptance also use real application login, exercise both allowed and denied users, view the live tab, pause, manually take over, return control, compare the output against the source, retry an acknowledgement, and revoke. A fixture pass alone does not prove the release or a real workspace connection.

For Cloudflare Workers and Sites use [the D1 adapter for Reel metrics](bridge-d1.md).

## Continued access

Both adapters require an allowDevice callback in addition to allowUser. Before handing the grant to the user, bind its opaque device ID to the verified principal in your server-side authorization store. Match app, workspace and current device owner. Check current workspace membership, live application access and your own device policy on every call. Return true only while all remain valid. Deny missing, stale, revoked or unreachable records. Do not store the bearer credential or a user's OAuth token in the mapping. The machine credential alone cannot satisfy this check. The Node adapter checks again after a planning response. A lost permission blocks the next checkpoint and delivery. It cannot recall a completed browser action. A device receiving a denial pauses. Review its status before resuming. Test loss of permission between claim and result with real workspace membership before production.

For an on-demand, application-independent check of a protected page in the paired browser, see [Website sessions](bridge-sessions.md). Include the adjacent src/bridge-session.mjs module when copying either adapter. A public page or device heartbeat cannot establish authentication.

For existing devices, follow [signed Bridge updates](bridge-extensions.md) to add reviewed skills without replacing browser sessions.

For multiple accounts on one site, see [separate browser profiles](bridge-profiles.md). Bind the approved profile to the account before dispatch.
