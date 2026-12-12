import type {WorkspaceAppAuth} from './auth.js';
export type ResultUsage = {kind:'usage';eventId:string;occurredAt:string;provider:string;requestId:string;agentKind?:'root'|'subagent'|'unknown';inputTokens?:number;outputTokens?:number;cachedInputTokens?:number;cacheWriteTokens?:number;estimatedCostUsdMicros?:number};
export type ResultOutcome = {kind:'outcome';eventId:string;occurredAt:string;outcomeType:string;outcomeId:string};
export type ResultReference = {kind:'reference';eventId:string;occurredAt:string;operationRef:string;workId:string};
export declare function createResultsReporter(config:{auth:WorkspaceAppAuth;resource:string;sourceId:string;fetch?:typeof fetch;allowLocalhost?:boolean}):Readonly<{submit(request:Request,entries:Array<ResultUsage|ResultOutcome|ResultReference>):Promise<Response>}>;

export type ReportingUsage = {kind:"usage";eventId:string;occurredAt:string;provider:string;requestId:string;agentKind?:"root" | "subagent" | "unknown";inputTokens?:number;outputTokens?:number;cachedInputTokens?:number;cacheWriteTokens?:number;estimatedCostUsdMicros?:number};

export type ReportingDevelopmentAttestation = {version:1;workspaceId:string;environment:"local" | "dev" | "beta" | "prod";repository:string;workItemId:string;artifact:"deployment";reference:string;kind:"feature" | "fix";verification:"delivery_accepted" | "independent_retest_passed";occurredAt:string;title:string;metric:string;evidence:string;manualMinutes:number;reviewMinutes:number;hourlyRateEur:number;signature:string};

export type ReportingWorkCompletion = {kind:"work_completion";eventId:string;occurredAt:string;work:{producerId:string;workId:string;revision:number};contributors:Array<{actorId:string;role:"coordinator" | "developer" | "processor"}>;comparison:{manualMinutes:number;reviewMinutes:number;hourlyRateEur:number};proof:({type:"document";documentDigest:string;workflowId:string;processedReceipt:string;assignedReceipt:string;filedReceipt:string} | {type:"development";repository:string;workItemId:string;jobId:string;threadId:string;releaseRevision:string;completionReceipt:string;releaseReceipt:string;outcome:"feature" | "fix";attestation:ReportingDevelopmentAttestation})};

export type InstallationResultEntry = ReportingUsage | ReportingWorkCompletion;
export type ResultsOutboxRow = {key:string;scope:string;eventId:string;body:string;digest:string;version:number;state:'pending'|'sending'|'delivered'|'quarantined';leaseUntil:number;receipt?:string;reason?:string};
/** All methods must be durable and atomic across producer processes; list returns only pending/expired leased rows for the exact scope. */
export interface ResultsOutboxStore {
  putIfAbsent(row:ResultsOutboxRow):Promise<ResultsOutboxRow>;
  list(scope:string,limit:number):Promise<ResultsOutboxRow[]>;
  compareAndSet(key:string,expectedVersion:number,next:ResultsOutboxRow):Promise<boolean>;
}
export declare function serializeReceiptProof(value:unknown):string;
export declare function receiptProofDigest(value:unknown):Promise<string>;
export declare function createInstallationResultsReporter(config:{resource:string;sourceId:string;environment:'local'|'dev'|'beta'|'prod';tokenProvider:()=>Promise<string>;store:ResultsOutboxStore;fetch?:typeof fetch;allowLocalhost?:boolean}):Readonly<{
  enqueue(entries:InstallationResultEntry[]):Promise<string[]>;
  flush(limit?:number):Promise<{attempted:number;delivered:number;quarantined:number}>;
}>;
