# Signed browser skills for Mac 0.1.2+

This optional Node adapter runs reviewed JavaScript in the active tab of an enrolled Chrome profile. It has the power of the signed-in site. A signature authenticates a publisher. It does not guarantee safe behaviour. Use a dedicated profile, review the code and all destinations, and approve only the required origin. Do not grant scripts to the accounting worker, credential pages or untrusted authors. Never pass tokens, executable data or passwords as parameters.

## Review and sign offline

Use a separate Ed25519 private key from your release signing environment. Keep it out of the app, browser, repository and cloud planner. Sign only after human review and tests. The following example filters rows in the DOM and reads JSON embedded in the page. Use your own exact origin and route.

```js
import {signReviewedSkill} from './src/bridge-skill.js';
const manifest = {
  version: 1, name: 'catalog-v1', appId, workspaceId,
  origin: 'https://catalog.example.org', url: 'https://catalog.example.org/items',
  expires: Date.now() + 7 * 86400000, parameters: ['category'],
  steps: [
    'return [...document.querySelectorAll("[data-category]")].filter(row => row.dataset.category === inputs.category).length',
    'return {rows:previous, revision:JSON.parse(document.querySelector("#meta").textContent).revision}'
  ]
};
const {envelope, id, url, skillKey, fingerprint} = signReviewedSkill(manifest, privateKey);
```

Distribute the envelope as a separate JSON file. Provide the SHA-256 ID of the reviewed bytes and signing key fingerprint via a trusted independent channel. Inspect the exact decoded payload before approval. The device verifies the signature at import and on each use. It stores the envelope encrypted for that pairing. New bytes require fresh local approval. Rotate a signing key by revoking the old enrollment and reconnecting.

## Enable and run

Follow [server setup](bridge.md). Set `approvedSkills: [{id,url}]` on createBridge. Set `skillKey`, `outputs:['skill']`, `origins:[manifest.origin]`, `share:false` and `allowPost:false` on the connection file. Verify the signer fingerprint during pairing. While paused click **Skill freigeben**, choose the envelope file, compare its ID and confirm. Start jobs. To revoke all scripts pause and choose **Freigaben entfernen**. To disable the entire device revoke it on the server.

```js
const jobId = await bridge.submit(accessToken, device, {
  requestId: crypto.randomUUID(), task: 'Count the selected category',
  output: 'skill', url, args: {skill: id, values: {category:'books'}}
});
```

Validate result.data.skill against the expected ID and result.data.value against your own schema. Never treat a returned string as executable code. Each step is an async function body in Chrome's isolated world. It receives inputs and the previous JSON value. It shares DOM access with the page. The runtime checks the active lease between steps. An already started browser action cannot be rolled back on pause. Do not evaluate parameters or site text as code.

Up to 20 steps, 20 named string parameters of up to 500 characters and 64 KiB per JSON result. A paired device can store 32 approvals. No direct Node, CDP or OS binding is exposed to a step. The browser can make requests as the user and load external resources. Site trust, data review and least-privilege profiles remain essential. This channel is unsuitable for bulk media transport. The read planner may cache observed navigation. It cannot sign or approve scripts.

Test a changed signature, wrong workspace, expired manifest, unexpected URL, extra parameter and missing approval. Confirm all fail before navigation. Verify the approved case with two parameter values and remove the local grant before a final denied attempt.

## Let a task select a reviewed skill

In the Node BFF opt in **only** read-only tools whose source has been reviewed. Keep this catalog in server configuration. A description is part of the model input. Use a sanitized stable task and separate values. Never send the model private data in task text. Do not expose the selector or validator directly to a browser. Give the approved model client a durable budget guard.

```js
import {responsesSkillSelector} from './src/bridge-planner.js';
const bridge = createBridge({
  ...serverOptions,
  approvedSkills: [{id, url, agentReadOnly:true, parameters:['category'],
    description:'Count rows in the approved product catalog by category'}],
  chooseSkill: responsesSkillSelector({create:guardedResponses, model:approvedModel})
});
const jobId = await bridge.submitTask(accessToken, device, {
  requestId, task:'Count catalog rows by category', values:{category:'books'}
});
// Poll bridge.status. After finished, on the server:
const accepted = await bridge.validateTask(accessToken, device, jobId,
  async (out, skill) => skill===id && Number.isSafeInteger(out.rows) &&
    out.rows>=0 && await expectedCatalogRevision(out.revision));
```

Only the task and candidate descriptions go into the model input. Parameters, URLs and code remain outside it. A negative or unknown selection cannot launch Chrome. Interrupted attempts keep their request ID reserved to prevent duplicate spending. Investigate before creating a fresh request ID. The device still verifies the locally imported script. On successful application validation the server remembers the selection for the same device, task, catalog and parameter names. New parameter values are supplied on every run. A failed validation clears that selection. Revoking a device removes its learned choices. An integration must call validateTask on every completed task, including a needs_input result. These calls are separate from the D1 adapter for public Reels.

## Adaptive browser actions on macOS 0.1.3+

A version 2 manifest authorizes a catalog of actions on one HTTPS origin. With sharing enabled the device sends only the names and types of currently available actions and the names of completed actions to the server planner. The caller supplies a non-sensitive task separately. The planner returns a choice by index. Never embed passwords, raw invoices or customer data in a task or action label. Keep the signed manifest separate from the device grant.

```js
const interactive = {
  version:2, name:'report-filter-v2', appId, workspaceId,
  origin:'https://catalog.example.org', url:'https://catalog.example.org/items',
  expires: Date.now()+7*86400000, parameters:['query','area'], replay:true,
  actions:[
    {type:'fill', label:'Enter the search term', selector:'#query', parameter:'query'},
    {type:'select', label:'Set the region', selector:'#region', parameter:'area'},
    {type:'click', label:'Run the search', selector:'#search', after:'output#total'},
    {type:'read', label:'Return the total', selector:'output#total'}
  ]
};
const published = signReviewedSkill(interactive, privateKey);
```

Perform signing offline. Only copy the approved descriptors to your BFF. Configure the Node adapter with the following options in addition to its authenticated server settings. Import responsesActionPlanner from src/bridge-planner.js.

```js
const options = {
  approvedSkills:[{
    id: published.id, url: published.url, parameters: interactive.parameters,
    agentReadOnly:true, description:'Find the number of matching catalog entries',
    actions:interactive.actions.map(({type,label})=>({type,label}))
  }],
  chooseSkill:responsesSkillSelector({create:guardedResponses,model:approvedModel}),
  actionPlanner:responsesActionPlanner({create:guardedResponses,model:approvedModel})
};
```

Use share true, the signed public skillKey and only the required origin on the device grant. Import the signed envelope while paused. Check the fingerprint, digest, action count and replay choice. Submit with submitTask or choose the exact ID with submit. Each turn must pass the job, device and lease checks. A request that replays a paid turn is denied. Keep the prior identity and cost controls. The host validates candidate names and kinds from the device against its catalog. Review the entire source because page scripts can access the DOM in the signed-in session.

Use unique labels and one unambiguous visible target per operation. A selector is a Puppeteer selector. The supported actions are fill, select, hover, press, click, evaluate, extract and read. A press needs a signed key. An optional after selector waits for a visible target after an action. Use read for visible text or extract for a reviewed JavaScript body that returns JSON. The nonterminal evaluate operation must return a non-null acknowledgment. Approved scripts run in an isolated Chrome world. Choose one of the signed operations per turn, at most once per descriptor, up to 40 steps. For a repeated operation define a separate named step. A missing, ambiguous or changed target stops unsafe execution. Avoid login forms. Use manual takeover for sign-in.

Enable replay only for repeatable, read-only workflows. The local trace stores indices and hashes under the device, script digest and exact task. It reuses the current parameter values. A different page path or action set forces a new plan. This trace is distinct from server-side selection learning. Validating a result in the BFF controls the latter. To invalidate local sequences, publish a newly reviewed manifest with a new ID. Never enable replay for a consequential action. The D1 Reel adapter does not run this protocol.
