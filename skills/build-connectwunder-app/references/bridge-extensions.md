# Updating an already paired app

Use Bridge 0.1.12 or newer on Apple silicon. The native updater installs Bridge. An app release separately offers a signed manifest on the authenticated device endpoint. One initial pairing is still required for a new app. Keep the same endpoint, app ID, workspace, device ID and secret during an upgrade. Do not enroll again, disconnect, clear cookies or replace the Chrome profile.

## Preparing a release

Keep one Ed25519 publisher private key in protected signing storage outside the source tree, app host and downloads. Back it up securely. Publish the public fingerprint through an independent trusted channel. The first pairing alone does not authenticate a new publisher. Build each workspace release offline with the reviewed [skills](bridge-skills.md) and [session rules](bridge-sessions.md).

```js
import {signBridgeExtension} from '@connectwunder/app-kit/bridge-skill';

const release = signBridgeExtension({
  appId, workspaceId, endpoint, title: 'Reports', revision: 2, expires,
  permissions: {
    origins: ['https://reports.example'], outputs: ['session', 'skill'],
    allowPost: false, share: false
  },
  skills: [reviewedReportSkill], rules: [sessionRule]
}, publisherPrivateKey);
```

Use an increasing integer revision and a fixed UTC expiry in milliseconds no later than any skill expiry. Never sign multiple different packets for the same revision. Ship only the resulting public release. Limit it to 32 unique skills, 20 rules including retained local rules, and a base64 payload shorter than 360000 characters. Supply the complete list of active skills. Rules with matching site IDs replace prior rules. Other local rules must remain compatible. The signature authenticates code that can use the logged-in session. Review the implementation and intended data flows before signing.

## Device exchange

Configure the optional handler on createBridge, createSessionBridge or createReelBridge. Authorize the extensions operation alongside the existing job operations in allowDevice. Keep enrollment, revocation and workspace membership checks active. If you vendor the adapter, include bridge-extension.mjs.

```js
const extensions = async ({device, appId, workspaceId, endpoint, installed}) => {
  const release = await getReviewedRelease({appId, workspaceId, endpoint});
  if (!release) return null;
  if (installed === release.digest) {
    await recordInstalledIfStillAuthorized(device, release.digest);
  }
  return release;
};
```

The authenticated device sends op `extensions` and installed as null or the SHA-256 digest of its accepted manifest. An offer returns the signed packet. Once saved locally the next check acknowledges the same digest. This is a device report, not remote attestation. Make acknowledgements idempotent and conditional on the same active device, workspace and current release. Keep the previous job path until confirmed, avoid switching during an active lease and gate new jobs by device. Register approved skill IDs and URLs with the app's existing server-side job policy separately. Do not accept code, arbitrary URLs or capability changes from job submissions.

## Migration and acceptance

1. Check an existing session on the paired Mac. Update the native app and select the original connection under **Meine Apps**. Leave the original browser profile in place.
2. Let the running Bridge check automatically or use the manual update check in the app view. Choose **Erweiterung prüfen**, verify the endpoint, publisher fingerprint, requested permissions and skills, then approve. Declining leaves the current installation unchanged.
3. Automatic updates are opt-in. They allow new signed code with the same publisher, app title, origins, outputs, request and AI permissions, skill names, versions, URLs, parameter definitions, action labels, replay policy and session rules. Code can change within those rights. Expanded rights, key rotation and expired prior releases require renewed review. Older revisions and conflicting packets at the same revision are rejected.
4. Confirm the digest on the server, check the same session again and run one read-only job. Verify a second device stays unchanged until approved. A network retry must keep the same digest. To revert, sign a corrected release with a higher revision. Never reset pairing to force an update.
