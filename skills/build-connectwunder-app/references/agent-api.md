# Secure application API

Mount createAgentAPI from @connectwunder/app-kit/agent-api on the server. Route
POST /api/v1 and POST /mcp to the same handler. Require TLS. Do not log headers
or bodies. Do not allow proxy headers or request parameters to choose a tenant.
Reject every other route by default. MCP supports stateless JSON responses.

Prefer OAuth when the issuer supports this specific resource. Independently
validate issuer, signature, audience, expiry and scopes using the issuer's
supported verifier before mapping an authenticated principal to the local grant.
Never reuse a ConnectWunder workspace token with another audience. The example
below uses the built-in revocable API key path. Issue newAgentKey() once from
the owner-only session after a live identity check and CSRF protection. Show it
once, save only agentDigest(key), bind the record to the exact resource, actor,
workspace, explicit scopes and active/revoked state. Check grants each request.
Use distinct scopes for reading, drafts, provider spend, approvals and delivery.
Keep high-impact operations off the default tool list. Do not implicitly expose
all UI actions. Use transactions and revision checks for writes.

```js
import {createAgentAPI} from '@connectwunder/app-kit/agent-api'
export function handler(origin,resource,findActiveGrant,readStatus){
 return createAgentAPI({origin,resource,
  resolve:async identity=>findActiveGrant(resource,identity.digest),
  tools:[{name:'app_status',description:'Read own workspace status',
   scopes:['status.read'],readOnly:true,
   inputSchema:{type:'object',properties:{},additionalProperties:false},
   run:(_,grant)=>readStatus(grant)}]})
}
```

findActiveGrant returns null or {resource,active:true,scopes,actor,workspace}
after validating the binding. Optional expires is epoch milliseconds. siteIdentity
is only for verified platform identity from a trusted, non-spoofable ingress.
For an API client send Authorization Bearer with the key and JSON
{"name":"tools/list"} or {"name":"app_status","arguments":{}}.
For MCP use a client supporting HTTP with a protected authorization header.
Exclude secrets from responses, agent prompts, URLs and saved examples.
