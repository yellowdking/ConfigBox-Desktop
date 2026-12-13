export type NodeSource = 'SUBSCRIPTION' | 'CUSTOM';

export type AppModule = 'outputs' | 'nodes' | 'templates' | 'rules' | 'sync';

export interface ProxyNode {
  id: string;
  name: string;
  type: string;
  server: string;
  port: number;
  udp: boolean;
  dialerProxy?: string | null;
  source: NodeSource;
  subscriptionId?: string | null;
  originProfileId?: string | null;
  originProfileName?: string | null;
  originalDomain?: string | null;
  tags: string[];
  rawYaml: string;
}

export interface ExternalSubscription {
  id: string;
  name: string;
  url: string;
  namePrefix: string;
  tag: string;
  lastUpdatedAt: number;
  nodeCount: number;
  userinfo: string;
}

export interface ProxyGroupEntry {
  id: string;
  name: string;
  type: string;
  proxies: string[];
  url?: string | null;
  interval?: number | null;
  rawYaml: string;
  enabled: boolean;
  includeAllNodes: boolean;
  filterRegex: string;
  excludeRegex: string;
  dialerProxyGroup?: string | null;
}

export interface RuleEntry {
  id: string;
  type: string;
  payload: string;
  target: string;
  noResolve: boolean;
  enabled: boolean;
}

export interface ConfigTemplate {
  id: string;
  name: string;
  baseConfigYaml: string;
  proxyGroups: ProxyGroupEntry[];
  rules: RuleEntry[];
  ruleProvidersYaml: string;
  createdAt: number;
  updatedAt: number;
}

export type NodeSelectionMode = 'all' | 'tags' | 'manual';

export type GroupOrchestrationMode = 'auto' | 'board';

export interface OutputSubscription {
  id: string;
  name: string;
  alias: string;
  templateId: string;
  nodeSelectionMode: NodeSelectionMode;
  selectedTags: string[];
  selectedNodeIds: string[];
  groupMode: GroupOrchestrationMode;
  customGroups: ProxyGroupEntry[];
  overrideBaseYaml: string;
  extraRules: RuleEntry[];
  createdAt: number;
  updatedAt: number;
}

export interface DesktopSettings {
  subPort: number;
  subRunning: boolean;
  activeProfileId: string;
  activeOutputId: string;
}

export interface WorkspaceSnapshot {
  nodes: ProxyNode[];
  externalSubscriptions: ExternalSubscription[];
  templates: ConfigTemplate[];
  outputs: OutputSubscription[];
  activeOutputId: string;
  compiledYaml: string;
  compiledNodeCounts: Record<string, number>;
  settings: DesktopSettings;
  subServerRunning: boolean;
  subPort: number;
  dataDir: string;
}

export type SpeedtestMode = 'latency' | 'full' | 'tcping';

export type SpeedtestSort = 'default' | 'latency' | 'speed';

export interface SpeedtestSettings {
  latencyUrl: string;
  downloadUrl: string;
  timeoutMs: number;
  durationMs: number;
  threads: number;
}

export interface LatencyState {
  testing?: boolean;
  phase?: 'latency' | 'speed' | 'done';
  latencyMs?: number | null;
  speedMBps?: number | null;
  downMbps?: number | null;
  egressIp?: string | null;
  error?: string | null;
}

export interface SpeedtestRequest {
  requestId: string;
  mode: SpeedtestMode;
  nodes: ProxyNode[];
  contextProxies?: ProxyNode[];
  contextGroups?: ProxyGroupEntry[];
  latencyUrl?: string;
  downloadUrl?: string;
  timeoutMs?: number;
  durationMs?: number;
  threads?: number;
  concurrency?: number;
}

export interface SpeedtestProgressEvent {
  requestId: string;
  id: string;
  name: string;
  phase: 'latency' | 'speed' | 'done';
  done: boolean;
  latencyMs?: number | null;
  speedMBps?: number | null;
  downMbps?: number | null;
  egressIp?: string | null;
  error?: string | null;
}

export interface SpeedtestProgressSummary {
  done: number;
  total: number;
}

export function formatClashRule(rule: RuleEntry): string {
  const parts: string[] = [rule.type.trim()];
  const payload = rule.payload.trim();
  if (payload) parts.push(payload);
  const target = rule.target.trim();
  if (target) parts.push(target);
  if (rule.noResolve) parts.push('no-resolve');
  return parts.join(',');
}

export function isIpLiteral(host: string): boolean {
  const clean = host.trim().replace(/^\[|\]$/g, '');
  if (!clean) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) {
    return clean.split('.').every((n) => Number(n) >= 0 && Number(n) <= 255);
  }
  return clean.includes(':');
}

export function formatHostPort(server: string, port: number): string {
  const clean = server.trim();
  if (clean.includes(':') && !clean.startsWith('[')) {
    return `[${clean}]:${port}`;
  }
  return `${clean}:${port}`;
}

export function shortId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  }
  return Math.random().toString(36).slice(2, 10);
}

export interface SubscriptionUserinfo {
  text: string;
  expired: boolean;
}

function formatQuotaBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0B';
  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;
  const tb = gb * 1024;
  if (bytes >= tb) return `${(bytes / tb).toFixed(2).replace(/\.?0+$/, '')}T`;
  if (bytes >= gb) return `${(bytes / gb).toFixed(1).replace(/\.0$/, '')}G`;
  if (bytes >= mb) return `${(bytes / mb).toFixed(1).replace(/\.0$/, '')}M`;
  if (bytes >= kb) return `${Math.round(bytes / kb)}K`;
  return `${Math.round(bytes)}B`;
}

export function formatSubscriptionUserinfo(
  raw?: string | null,
): SubscriptionUserinfo | null {
  if (!raw || !raw.trim()) return null;
  let upload: number | undefined;
  let download: number | undefined;
  let total: number | undefined;
  let expire: number | undefined;

  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = Number(part.slice(idx + 1).trim());
    if (!Number.isFinite(val) || val < 0) continue;
    if (key === 'upload') upload = val;
    else if (key === 'download') download = val;
    else if (key === 'total') total = val;
    else if (key === 'expire') expire = val;
  }

  if (
    upload === undefined &&
    download === undefined &&
    total === undefined &&
    expire === undefined
  ) {
    return null;
  }

  const parts: string[] = [];
  const hasTraffic = upload !== undefined || download !== undefined;
  const used = (upload ?? 0) + (download ?? 0);

  if (total !== undefined && total > 0) {
    parts.push(`已用 ${formatQuotaBytes(used)} / ${formatQuotaBytes(total)}`);
  } else if (hasTraffic) {
    parts.push(`已用 ${formatQuotaBytes(used)}`);
  }

  let expired = false;
  if (expire !== undefined && expire > 0) {
    const expireMs = expire > 1e12 ? expire : expire * 1000;
    const diffMs = expireMs - Date.now();
    if (diffMs <= 0) {
      expired = true;
      parts.push('已过期');
    } else {
      const days = Math.max(1, Math.ceil(diffMs / 86_400_000));
      parts.push(`剩 ${days} 天`);
    }
  }

  if (parts.length === 0) return null;
  return { text: parts.join(' · '), expired };
}

export interface SyncRelayStatus {
  mode: 'default' | 'custom' | string;
  hasCustom: boolean;
  officialUnlocked?: boolean;
}

export interface SyncPingInfo {
  ok: boolean;
  latencyMs: number;
}

export interface SyncPairedDevice {
  deviceId: string;
  label: string;
  platform: string;
  pairedAt: number;
}

export interface SyncOverview {
  relay: SyncRelayStatus;
  localDeviceId: string;
  localDeviceLabel: string;
  pairedDevices: SyncPairedDevice[];
}

export interface SyncInboxItem {
  itemId: string;
  msgId: string;
  senderDeviceId: string;
  senderLabel: string;
  senderPlatform: string;
  createdAt: number;
  expiresAt: number;
  totalBytes: number;
  profileCount: number;
  profileNames: string[];
  exportedAt: string;
  bundleSchemaVersion?: number;
  nodeCount?: number;
  templateCount?: number;
  outputCount?: number;
}

export interface SyncReceivePreview {
  previewId: string;
  sourceDevice: string;
  sourcePlatform: string;
  exportedAt: string;
  profileCount: number;
  profileNames: string[];
  bundleSchemaVersion?: number;
  nodeCount?: number;
  templateCount?: number;
  outputCount?: number;
}

export interface SyncFlowSession {
  sessionId: string;
  purpose: 'pair' | 'oneshot' | 'direct' | 'receive' | string;
  role: 'initiator' | 'responder' | string;
  mode: number;
  state: string;
  pairUri?: string;
  roomCode?: string;
  expiresAt?: string;
}

export interface SyncFlowStatus {
  sessionId: string;
  purpose: string;
  role: string;
  mode: number;
  state:
    | 'waiting_peer'
    | 'awaiting_sas_input'
    | 'awaiting_sas_confirm'
    | 'transferring'
    | 'ready_preview'
    | 'completed'
    | 'error'
    | 'cancelled'
    | string;
  pairUri?: string;
  roomCode?: string;
  expiresAt?: string;
  sas?: string;
  sasAttemptsRemaining?: number;
  bytesDone?: number;
  bytesTotal?: number;
  message?: string;
  pairedDevice?: SyncPairedDevice;
  preview?: SyncReceivePreview;
}

export interface SyncDirectSendResult {
  status: 'sent_spool' | 'suggest_pipe' | 'pipe_offer_ready' | string;
  msgId?: string;
  sessionId?: string;
  pairUri?: string;
  roomCode?: string;
  expiresAt?: string;
  message?: string;
}

export interface SyncImportSummary {
  mode: 'merge' | 'overwrite' | string;
  profilesAdded: number;
  profilesUpdated: number;
  totalProfiles: number;
  nodesAdded?: number;
  nodesUpdated?: number;
  templatesAdded?: number;
  templatesUpdated?: number;
  outputsAdded?: number;
  outputsUpdated?: number;
}

export interface SyncApplyResponse {
  summary: SyncImportSummary;
  snapshot: WorkspaceSnapshot;
}

export interface SyncTabProps {
  snapshot: WorkspaceSnapshot;
  onSnapshotUpdated: (next: WorkspaceSnapshot) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}
