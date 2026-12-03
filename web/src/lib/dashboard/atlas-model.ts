export type Edition = {
  runtimeOriginals?: { deployments: number; observed: number; available: number; uniqueOriginals: number };
  id: string;
  cutoff?: string;
  capturedAt?: string;
  createdAt?: string;
  completedAt?: string;
  publishedAt?: string;
  status: 'building' | 'failed' | 'draft' | 'published';
  counts?: { hooks?: number; attached?: number; documented?: number; reviewed?: number; pending?: number; mechanisms?:number; economicWitnesses?:number; sourcePaths?:number;bounded?:number;sufficient?:number;revisionRequired?:number };
  publication?: { eligible: boolean; required?: number; ready?: number; missing?: number;citations?:{failed:number;claims:number;claimLinks:number;receiptLogLinks:number} };
  progress?: { batches?: number; hooks?: number; phase?:string;files?:number;totalFiles?:number };
  gapCount?: number;
  error?: string;
};

export type Deployment = {
  id?: string;
  chainId: number;
  address: string;
  name?: string | null;
  chainName?: string;
  family?: string | null;
  category?: string;
  categoryLabel?: string;
  sourceStatus?: string;
  evidenceStatus?: string;
  classificationStatus?: string;
  dimensions?: Dimensions;
  deployment?: { dimensions?: Dimensions; state?: string };
};

export type Dimensions = {
  family?: string | null;
  liquidityModel?: string | null;
  feeMechanisms?: string[];
  beneficiaries?: string[];
  callbackFlags?: string[];
  sourceStatus?: string;
  observationStatus?: string;
  reviewStatus?: string;
};

export type Provenance = {
  id: string;
  label: string;
  kind?: string;
  poolId?: string;
  url?: string | null;
  status?: string;
  details?: string | string[] | Record<string, unknown>;
  chainId?: number;
  blockNumber?: number;
  blockHash?: string;
  timestamp?: string | number;
  txHash?: string;
  caseId?: string;
  path?: string;
  file?: string;
  compilationId?: string;
  verificationId?: number;
  sourceSha256?: string;
  startLine?: number;
  endLine?: number;
  beneficiary?: string;
  balanceBeforeRaw?: string;
  balanceAfterRaw?: string;
  amountRaw?: string;
  pinnedState?: Record<string, unknown>[];
  entries?: { txHash: string; logIndex: number; amountRaw: string; raw: Record<string, unknown> }[];
  abiDeclarations?: string[];
  publisherDocument?: { file: string; url: string; sha256: string; retrievedAt: string; text: string };
  sources?: { file: string; sha256: string; bytes?: number }[];
  callbacks?: { function: string; file: string; start: number; end: number; sha256: string }[];
  sourceExcerpts?: { file: string; start: number; end: number; lines: string[]; sha256?: string }[];
};

export type Claim = {
  id: string;
  title: string;
  statement: string;
  status?: string;
  scope?: string;
  provenanceIds?: string[];
  caseIds?: string[];
};

export type Movement = {
  outputSplit?: import('./gross-output-split').OutputSplit;
  role?: string | null;
  stage?: string | null;
  payer?: string | null;
  recipient?: string | null;
  beneficiary?: string | null;
  asset?: string | null;
  assetId?: string | null;
  assetSymbol?: string | null;
  amount?: string | number | null;
  amountRaw?: string | number | null;
  scope?: string | null;
  caseId?: string | null;
  claimId?: string | null;
  logIndices?: number[];
  logIndexes?: number[];
  traceIndexes?: number[];
  stageLabel?: string;
  proofStatus?: string;
  formula?: string;
  rate?: string;
  poolId?: string | null;
};

export type Case = {
  id: string;
  title: string;
  summary?: string;
  kind?: string;
  poolId?: string;
  chainId?: number;
  txHash?: string;
  blockNumber?: number | string;
  blockHash?: string;
  timestamp?: string | number | null;
  url?: string | null;
  logs?: {
    logIndex: number;
    address?: string;
    event?: string;
    topics?: string[];
    data?: string;
    decoded?: Record<string, unknown>;
  }[];
  traces?: {
    index: number;
    type?: string;
    method?: string;
    from?: string;
    to?: string;
    amountRaw?: string;
    url?: string | null;
  }[];
  flows?: Movement[];
};

export type Observation = {
  id: string;
  title: string;
  detail?: string;
  kind: string;
  timestamp?: string | number | null;
  blockNumber?: number | string | null;
  caseId?: string | null;
  provenanceId?: string | null;
};

export type Relation = {
  id?: string;
  label: string;
  targetLabel?: string;
  type: string;
  scope?: string;
  from?: string | Deployment;
  to?: string | Deployment;
  provenanceIds?: string[];
  evidenceId?: string | null;
  caseId?: string | null;
  sourceEvidenceId?: string | null;
};

export type Dossier = {
  id: string;
  deployment: Deployment;
  runtimeOriginal?: { status: 'unavailable'; reason: string } | {
    status: 'available'; sha: string; codeSize: number; blockNumber: number; blockHash: string; reused: boolean;
    recoveredFrom: {
      method: 'pinned-block' | 'later-block-digest-match' | 'retained-artifact-digest-match';
      deployment: string; retrievedBlockNumber?: number; artifact?: string;
    };
  };
  dimensions?: Dimensions;
  engineering?: {
    summary?: string;
    permissions?: string[];
    architecture?: string[];
    liquidity?: string[];
    findings?: string[];
    unknowns?: string[];
  };
  economics?: {
    summary?: string;
    rewardFlows?: Movement[];
    evidenceGaps?: string[];
    routes?: { from: string; to: string; description: string; claimId: string }[];
  };
  provenance?: Provenance[];
  claims?: Claim[];
  cases?: Case[];
  timeline?: Observation[];
  relationships?: Relation[];
  state?: {
    runtime?: Record<string, unknown> | null;
    proxy?: Record<string, unknown> | null;
    reads?: { name: string; value: unknown; blockNumber?: number; blockHash?: string; provenanceId?: string }[];
  };
  review?: {
    status?: string;
    issues?: string[];
    coverage?: {verdict:string; reason:string};
    required?: boolean;
    fingerprint?: string;
    reviewedAt?: string;
    limit?: string;
    roles?: Record<string, { agent: string; model: string; effort: string; finding: string }>;
    decisions?: { claimId: string; verdict: string; challenge: string; reason: string; proofIds?: string[] }[];
  };
};

export type Operations = {
  originals?: {edition:Edition;kind:string;total:number;nextCursor?:string;chains?:number[];chain?:number|null;q?:string;
    originals:{key:string;sha:string;kind:string;count?:number}[]};
  gapReport?: { edition: Edition; total: number; unscanned: number; note?: string; nextCursor?: string;
    recovery?: {recovered:number;knownEmpty:number;events:number;receipts:number;originals?:number;
      receiptScope?:{spanTransactions:number;targets:number;spanTargets:number;
        outside:{hookless:number;otherHook:number;unresolvedPool:number};additionalOriginals:number}};
    gaps: { chainId: number; manager?: string; kind: string; fromBlock?: number; toBlock?: number; key?: string; range?: string; reason: string }[] };
  published?: Edition | null;
  latest?: Edition | null;
  editions?: Edition[];
  nextRunAt?: string | null;
  writable?: boolean;
  running?: string | null;
};

export type AtlasDirectory = {
  edition?: Edition | null;
  rows?: Deployment[];
  hooks?: Deployment[];
  total?: number;
  nextCursor?: string;
  categories?: { id: string; label: string }[];
  chains?: { chainId: number; name: string }[];
};

export type Related = { nodes?: Deployment[]; edges?: Relation[]; totalEdges?: number; groups?: { id: string; label: string; count: number }[] };
export type SourceExcerpt = { file: string; first: number; last: number; totalLines?: number; lines: string[] };

export type AtlasPage = {
  view: 'atlas' | 'matrix' | 'compare' | 'hook' | 'operations';
  edition?: Edition | null;
  preview?: boolean;
  operations?: Operations;
  directory?: AtlasDirectory;
  selection?: Deployment[];
  dossiers?: Dossier[];
  related?: Related;
  externalEvidence?: Provenance;
  sourceExcerpt?: SourceExcerpt;
  sourceError?: string;
  error?: string;
  notes?: string[];
};

export function deploymentId(deployment: Deployment) {
  return deployment.id || `${deployment.chainId}:${deployment.address.toLowerCase()}`;
}

export function deploymentName(deployment: Deployment) {
  return deployment.name && !/^0x[a-f0-9]{40}$/i.test(deployment.name)
    ? deployment.name : deployment.address;
}

export function deploymentChain(deployment: Deployment) {
  return deployment.chainName || `Chain ${deployment.chainId}`;
}

export function isReviewed(status: string | null | undefined) {
  return ['reviewed', 'verified', 'reproduced'].includes(status || '');
}

export function parts(id: string) {
  const match = /^(\d{1,12}):(0x[a-f0-9]{40})$/i.exec(id);
  return match ? { chain: match[1], address: match[2].toLowerCase() } : null;
}

export const mechanisms = [
  { key: 'family', label: 'Design family' },
  { key: 'liquidityModel', label: 'Liquidity' },
  { key: 'feeMechanisms', label: 'Fee mechanics' },
  { key: 'beneficiaries', label: 'Beneficiaries' },
  { key: 'reviewStatus', label: 'Research status' },
] as const;

export function cell(deployment: Deployment, key: typeof mechanisms[number]['key']) {
  const value = (key === 'reviewStatus' && deployment.classificationStatus) ||
    deployment.dimensions?.[key] || deployment.deployment?.dimensions?.[key] ||
    (key === 'family' ? (deployment.family || deployment.categoryLabel) :
      key === 'reviewStatus' ? (deployment.classificationStatus || deployment.evidenceStatus) : undefined);
  return (Array.isArray(value) ? value : value ? [value] : [])
    .filter((item) => typeof item === 'string' && !/^(other|unclassified|unknown|unresolved)$/i.test(item));
}

export function movementAmount(entry: Movement) {
  if (entry.amount != null) {
    const display = String(entry.amount);
    return entry.assetSymbol && /^[+-]?[\d,.]+$/.test(display) ? display + ' ' + entry.assetSymbol : display;
  }
  if (entry.amountRaw != null) return entry.amountRaw + ' raw units' + (entry.assetSymbol ? ' of ' + entry.assetSymbol : '');
  return 'Amount unavailable';
}

export function human(value: string | null | undefined) {
  if (!value) return '';
  const result = /^[a-z]+(?:[-_][a-z\d]+)+$/.test(value) ? value.replace(/[-_]/g, ' ') : value;
  return result[0]?.toUpperCase() + result.slice(1);
}

const utcDay = new Intl.DateTimeFormat('en-GB', {dateStyle:'medium', timeZone:'UTC'});
const utcMinute = new Intl.DateTimeFormat('en-GB', {dateStyle:'medium', timeStyle:'short', timeZone:'UTC'});
const utcSecond = new Intl.DateTimeFormat('en-GB', {dateStyle:'medium', timeStyle:'medium', timeZone:'UTC'});

export function when(value: string | number | null | undefined, includeTime = false) {
  if (value === undefined || value === null || value === '') return '';
  const parsed = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
  if (Number.isNaN(parsed.getTime())) return '';
  return (includeTime ? utcMinute : utcDay).format(parsed);
}

export function whenExact(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '' : utcSecond.format(parsed);
}

export function atlasURL(view: AtlasPage['view'], snapshot?: string | null, parameters: Record<string, string | number | null | undefined> = {}) {
  const query = new URLSearchParams();
  if (view !== 'atlas') query.set('view', view);
  if (snapshot) query.set('snapshot', snapshot);
  for (const [key, value] of Object.entries(parameters)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  }
  return query.size ? `/dashboard?${query}` : '/dashboard';
}

export function indexURL(view: string, snapshot?: string | null, parameters: Record<string, string | number | null | undefined> = {}) {
  const query = new URLSearchParams({ view });
  if (snapshot) query.set('snapshot', snapshot);
  for (const [key, value] of Object.entries(parameters)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  }
  return `/dashboard?${query}`;
}

export function dossierURL(deployment: Deployment, snapshot?: string | null, back?: string) {
  return atlasURL('hook', snapshot, { chain: deployment.chainId, address: deployment.address, back });
}

export function relatedId(value: string | Deployment | undefined) {
  return typeof value === 'object' ? deploymentId(value) : value;
}
