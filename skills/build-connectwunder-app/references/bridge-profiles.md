# Multiple accounts on one paired device

App Kit 0.4.0 and ConnectWunder Bridge 0.1.35 or later support separate persistent Chrome profiles for one app. Each profile has its own local sign-ins, site storage and extensions. The paired app's website permissions, approved skills and update settings apply to all enabled profiles. Profiles separate sessions. They do not grant different application roles or prove an account's identity.

## Connect an additional account

1. In **Meine Apps**, select the paired app. Under **Browserprofil → Profile verwalten**, give the account a local label and choose **Profil hinzufügen**. Confirm the app's access. The original profile remains **Standard**.
2. Choose the new profile, open the app browser, sign in personally and choose **Zurückgeben**. Site login, MFA and consent stay with the user. Use **Profil-ID kopieren** to copy the device's generated UUID. The label stays on the Mac.
3. Provide a signed-in account settings screen in your app. Let the user paste that ID once. Store it server-side against the authorized workspace, application, owner, device and application account. For a second account repeat these steps with another ID. Renaming keeps the ID. A blocked profile retains its local data and refuses new app jobs.
4. Check the session using your approved [session rule](bridge-sessions.md). Verify the intended account or organization separately before accepting sensitive results. A signed-in state alone does not identify the account.

## Dispatch

Use the app's authenticated server session. The example assumes the server has authorized the chosen account and loaded its saved mapping. The UUID is a routing key. It cannot replace user or device authorization. Never use a requested path, an email address, an arbitrary client-supplied profile ID or a fallback to another account.

```js
// Profile-bound operation. For a missing mapping, ask the owner to link the account.
const {device, browserProfileId} = await accounts.requireOwnedMapping(session, accountId);
if (!browserProfileId) throw new Error('account_not_linked');
const id = await bridge.submitSession(token, device, {
  requestId: crypto.randomUUID(), site: 'reports', browserProfileId
});
const status = await bridge.status(token, device, id);
```

Use the same top-level field for Node `submit` (read, reel, pdf and signed skill) and `submitTask` (approved skill selection), or D1 `submit` (reel). Both hosts support `submitSession`. All existing operation-specific validation still applies. A stable request ID represents one intent in one profile. Use a new request ID for a different profile, and keep the original ID when retrying delivery.

```js
const job = await bridge.submit(token, device, {
  requestId, browserProfileId, task: 'Read the approved report',
  output: 'skill', url: approvedUrl, args: {skill: approvedSkillId, values: {}}
});
```

Omit `browserProfileId` only for a deliberate standard-profile job. The selected local profile affects manual opening and local checks, never routing of an unqualified server job. Explicit null, empty strings, the literal "default" and paths are rejected. Up to 32 additional profiles per app. Execution is serial within a pairing. Profiles retain persistent sessions across restarts while the provider allows them.

## Upgrade and validation

- Upgrade the server adapter and its sibling modules together before enabling the field. Older server code can ignore unknown input. Keep one consistent server revision while processing profile-bound jobs. Existing database schemas and device registrations are retained.
- Preserve the device request header `X-CW-Browser-Profiles: 1` at ingress. New adapters withhold named-profile jobs from older clients without that capability. Missing support leaves the job queued until expiry. Preserve the top-level binding in claim, check, plan and result exchanges if adapting a custom machine route. Prefer the supplied adapters.
- Unknown, foreign, disabled or unavailable profiles return `needs_input` with `profile_unavailable`. Ask the owner to check the binding. Never resend without the ID. Device revocation stops all profiles.
- Test two separate logins on the same site, alternate the jobs, restart the Bridge and repeat. Check that the original session is still usable, a disabled ID is refused, swapping an ID on an existing request fails, and revoking the device prevents access. Run `node --test tests/browser-profiles.test.mjs` for synthetic server coverage.
- Private local integrations can require different routing. Their local operator configuration stays outside app jobs.
