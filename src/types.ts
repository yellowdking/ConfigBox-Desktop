export type NodeSource = 'SUBSCRIPTION' | 'CUSTOM';

export type AppModule = 'profiles' | 'nodes' | 'groups' | 'rules' | 'export';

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
  closeToTray: boolean;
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

export interface ProfilesTabProps {
  snapshot: PoolSnapshot;
  poolLatencies: Record<string, LatencyState>;
  onSelectProfile: (profileId: string) => Promise<void>;
  onCreateBlankProfile: (name: string, withStarter: boolean) => Promise<void>;
  onImportYaml: (name: string, rawYaml: string) => Promise<void>;
  onImportUrl: (url: string, name?: string) => Promise<void>;
  onImportDemo: () => Promise<void>;
  onRenameProfile: (profileId: string, newName: string) => Promise<void>;
  onDeleteProfile: (profileId: string) => Promise<void>;
  onRefreshSubscription: (profileId: string) => Promise<void>;
  onSyncFromPool: (profileId: string) => Promise<void>;
  onComposeProfile: (params: {
    name: string;
    baseProfileId: string;
    includeBaseGroups: boolean;
    includeBaseRules: boolean;
    donors: DonorSelectionInput[];
    selectedPoolKeys: string[];
    autoPopulateGroups: string[];
  }) => Promise<void>;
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
  onSaveProfile: (profile: SplitProfile, desc?: string) => Promise<void>;
  onCreateBlankProfile: (name?: string, withStarter?: boolean) => Promise<void>;
  onTestNodes: (nodes: ProxyNode[], modeOverride?: SpeedtestMode) => Promise<void>;
  onTestPoolNodes: (entries: GlobalPoolNode[], modeOverride?: SpeedtestMode) => Promise<void>;
  onResolveDomain: (domain: string) => Promise<string[]>;
  onConvertDomainToIp: (nodeIds: string[], chosenIp?: string) => Promise<void>;
  onRestoreDomain: (nodeIds: string[]) => Promise<void>;
  onTransferNodes: (
    nodeIds: string[],
    targetProfileId: string,
    moveNodes: boolean,
    targetGroups: string[],
  ) => Promise<void>;
  onAddFromPool: (
    poolKeys: string[],
    targetProfileId: string,
    targetGroups: string[],
  ) => Promise<void>;
  onParseRawYaml: (rawYaml: string) => Promise<ProxyNode[]>;
  onUpsertSub: (sub: NodeSubscription, fetchNow?: boolean) => Promise<void>;
  onRefreshSub: (subId: string) => Promise<void>;
  onRefreshAllSubs: () => Promise<void>;
  onDeleteSub: (subId: string, removeNodes: boolean) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export interface GroupsTabProps {
  snapshot: PoolSnapshot;
  onSaveProfile: (profile: SplitProfile, desc?: string) => Promise<void>;
  onCreateBlankProfile: (name?: string, withStarter?: boolean) => Promise<void>;
  onMixinGroups: (
    donorProfileId: string,
    groupNames: string[],
    populateNodes: boolean,
  ) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export interface RulesTabProps {
  snapshot: PoolSnapshot;
  onSaveProfile: (profile: SplitProfile, desc?: string) => Promise<void>;
  onCreateBlankProfile: (name?: string, withStarter?: boolean) => Promise<void>;
  onMixinRules: (donorProfileId: string, ruleIds: string[]) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export interface ExportTabProps {
  snapshot: PoolSnapshot;
  onToggleSubServer: (running: boolean, port?: number) => Promise<void>;
  onOpenClashImport: (subUrl: string) => Promise<void>;
  onCreateBlankProfile: (name: string, withStarter: boolean) => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
}
