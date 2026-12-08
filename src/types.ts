export type NodeSource = 'SUBSCRIPTION' | 'CUSTOM';

export type AppModule = 'profiles' | 'nodes' | 'groups' | 'rules' | 'export' | 'sync';

export interface ProfileMeta {
  id: string;
  name: string;
  subscriptionUrl: string;
  alias: string;
  createdAt: number;
  updatedAt: number;
  nodeCount: number;
  groupCount: number;
  ruleCount: number;
  relayBoundCount: number;
  subscriptionCount: number;
  isComposed: boolean;
  baseProfileName: string;
  subscriptionUserinfo: string;
}

export interface NodeSubscription {
  id: string;
  name: string;
  url: string;
  namePrefix: string;
  autoAddToGroups: string[];
  lastUpdatedAt: number;
  nodeCount: number;
  userinfo: string;
}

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
  rawYaml: string;
}

export interface GlobalPoolNode {
  key: string;
  node: ProxyNode;
  originProfileId: string;
  originProfileName: string;
}

export interface DonorSelectionInput {
  donorProfileId: string;
  selectedGroupNames: string[];
  selectedRuleIds: string[];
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
}

export interface RuleEntry {
  id: string;
  type: string;
  payload: string;
  target: string;
  noResolve: boolean;
  enabled: boolean;
}

export interface SplitProfile {
  meta: ProfileMeta;
  baseConfigYaml: string;
  proxies: ProxyNode[];
  proxyGroups: ProxyGroupEntry[];
  rules: RuleEntry[];
  ruleProvidersYaml: string;
  nodeSubscriptions: NodeSubscription[];
}

export interface DesktopSettings {
  subPort: number;
  subRunning: boolean;
  activeProfileId: string;
}

export interface PoolSnapshot {
  profiles: ProfileMeta[];
  allProfiles: SplitProfile[];
  globalNodePool: GlobalPoolNode[];
  activeProfile: SplitProfile | null;
  compiledYaml: string;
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

export interface ProfilesTabProps {
  snapshot: PoolSnapshot;
  poolLatencies: Record<string, LatencyState>;
  onSelectProfile: (profileId: string) => Promise<boolean>;
  onCreateBlankProfile: (name: string, withStarter: boolean) => Promise<boolean>;
  onImportYaml: (name: string, rawYaml: string) => Promise<boolean>;
  onImportUrl: (url: string, name?: string) => Promise<boolean>;
  onImportDemo: () => Promise<boolean>;
  onRenameProfile: (profileId: string, newName: string) => Promise<boolean>;
  onDeleteProfile: (profileId: string) => Promise<boolean>;
  onRefreshSubscription: (profileId: string) => Promise<boolean>;
  onSyncFromPool: (profileId: string) => Promise<boolean>;
  onComposeProfile: (params: {
    name: string;
    baseProfileId: string;
    includeBaseGroups: boolean;
    includeBaseRules: boolean;
    donors: DonorSelectionInput[];
    selectedPoolKeys: string[];
    autoPopulateGroups: string[];
  }) => Promise<boolean>;
  onSaveProfile: (profile: SplitProfile, desc?: string) => Promise<boolean>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export interface NodesTabProps {
  snapshot: PoolSnapshot;
  latencies: Record<string, LatencyState>;
  testingLatency: boolean;
  latencyProgress: SpeedtestProgressSummary | null;
  poolLatencies: Record<string, LatencyState>;
  testingPool: boolean;
  poolProgress: SpeedtestProgressSummary | null;
  speedtestMode: SpeedtestMode;
  speedtestSettings: SpeedtestSettings;
  onChangeSpeedtestMode: (mode: SpeedtestMode) => void;
  onChangeSpeedtestSettings: (patch: Partial<SpeedtestSettings>) => void;
  onCancelSpeedtest: () => Promise<void>;
  onSaveProfile: (profile: SplitProfile, desc?: string) => Promise<boolean>;
  onSaveProfileWithUndo: (
    prevProfile: SplitProfile,
    nextProfile: SplitProfile,
    undoMsg: string,
  ) => Promise<boolean>;
  onCreateBlankProfile: (name?: string, withStarter?: boolean) => Promise<boolean>;
  onTestNodes: (nodes: ProxyNode[], modeOverride?: SpeedtestMode) => Promise<void>;
  onTestPoolNodes: (entries: GlobalPoolNode[], modeOverride?: SpeedtestMode) => Promise<void>;
  onResolveDomain: (domain: string) => Promise<string[]>;
  onConvertDomainToIp: (nodeIds: string[], chosenIp?: string) => Promise<boolean>;
  onRestoreDomain: (nodeIds: string[]) => Promise<boolean>;
  onTransferNodes: (
    nodeIds: string[],
    targetProfileId: string,
    moveNodes: boolean,
    targetGroups: string[],
  ) => Promise<boolean>;
  onAddFromPool: (
    poolKeys: string[],
    targetProfileId: string,
    targetGroups: string[],
  ) => Promise<boolean>;
  onParseRawYaml: (rawYaml: string) => Promise<ProxyNode[]>;
  onPatchNodeRawYaml: (
    node: ProxyNode,
    name: string,
    server: string,
    port: number,
    udp: boolean,
    dialerProxy?: string | null,
  ) => Promise<ProxyNode>;
  onExportUris: (nodes: ProxyNode[]) => Promise<string[]>;
  onUpsertSub: (sub: NodeSubscription, fetchNow?: boolean) => Promise<boolean>;
  onRefreshSub: (subId: string) => Promise<boolean>;
  onRefreshAllSubs: () => Promise<boolean>;
  onDeleteSub: (subId: string, removeNodes: boolean) => Promise<boolean>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export interface GroupsTabProps {
  snapshot: PoolSnapshot;
  onSaveProfile: (profile: SplitProfile, desc?: string) => Promise<boolean>;
  onSaveProfileWithUndo?: (
    prevProfile: SplitProfile,
    nextProfile: SplitProfile,
    undoMsg: string,
  ) => Promise<boolean>;
  onCreateBlankProfile: (name?: string, withStarter?: boolean) => Promise<boolean>;
  onMixinGroups: (
    donorProfileId: string,
    groupNames: string[],
    populateNodes: boolean,
  ) => Promise<boolean>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export interface RulesTabProps {
  snapshot: PoolSnapshot;
  onSaveProfile: (profile: SplitProfile, desc?: string) => Promise<boolean>;
  onSaveProfileWithUndo: (
    prevProfile: SplitProfile,
    nextProfile: SplitProfile,
    undoMsg: string,
  ) => Promise<boolean>;
  onCreateBlankProfile: (name?: string, withStarter?: boolean) => Promise<boolean>;
  onMixinRules: (donorProfileId: string, ruleIds: string[]) => Promise<boolean>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export interface ExportTabProps {
  snapshot: PoolSnapshot;
  onToggleSubServer: (running: boolean, port?: number) => Promise<number | null>;
  onOpenClashImport: (subUrl: string) => Promise<void>;
  onCreateBlankProfile: (name: string, withStarter: boolean) => Promise<boolean>;
  onNotify: (msg: string, isError?: boolean) => void;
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
}

export interface SyncReceivePreview {
  previewId: string;
  sourceDevice: string;
  sourcePlatform: string;
  exportedAt: string;
  profileCount: number;
  profileNames: string[];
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
}

export interface SyncApplyResponse {
  summary: SyncImportSummary;
  snapshot: PoolSnapshot;
}

export interface SyncTabProps {
  snapshot: PoolSnapshot;
  onSnapshotUpdated: (next: PoolSnapshot) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}
