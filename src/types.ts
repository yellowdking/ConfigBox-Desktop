export type NodeSource = 'SUBSCRIPTION' | 'CUSTOM';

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
  rawYaml: string;
}

export interface GlobalPoolNode {
  key: string;
  node: ProxyNode;
  originProfileId: string;
  originProfileName: string;
}

export interface DonorSelection {
  donorProfile: SplitProfile;
  selectedGroupNames: string[];
  selectedRuleIds: string[];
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
  lanShare: boolean;
  lanToken: string;
  activeProfileId: string;
  mihomoApiUrl: string;
  mihomoSecret: string;
  autoReloadMihomo: boolean;
  dohUrl: string;
  theme: string;
  launchAtLogin: boolean;
  closeToTray: boolean;
}

export interface PoolSnapshot {
  profiles: ProfileMeta[];
  allProfiles: SplitProfile[];
  globalNodePool: GlobalPoolNode[];
  activeProfile: SplitProfile | null;
  compiledYaml: string;
  previousYaml: string;
  settings: DesktopSettings;
  subServerRunning: boolean;
  lanIps: string[];
  canUndo: boolean;
  canRedo: boolean;
  dataDir?: string;
}

export interface LatencyState {
  testing?: boolean;
  latencyMs?: number | null;
  error?: string;
}

export interface MihomoControllerInfo {
  apiUrl: string;
  secret: string;
  source?: string;
  reachable?: boolean;
}

export type WorkspaceSection = 'profile' | 'pool' | 'composer' | 'subs';
export type ProfileTab = 'nodes' | 'groups' | 'rules' | 'settings';

export interface NodesTableViewProps {
  snapshot: PoolSnapshot;
  latencies: Record<string, LatencyState>;
  testingLatency: boolean;
  onSaveProfile: (profile: SplitProfile, desc?: string) => Promise<void>;
  onTestNodes: (nodes: ProxyNode[]) => Promise<void>;
  onResolveDomain: (domain: string) => Promise<string[]>;
  onConvertDomainToIp: (nodeIds: string[], chosenIp?: string) => Promise<void>;
  onTransferNodes: (
    nodeIds: string[],
    targetProfileId: string,
    moveNodes: boolean,
    targetGroups: string[],
  ) => Promise<void>;
  onParseRawYaml: (yaml: string) => Promise<ProxyNode[]>;
  onNotify: (msg: string) => void;
}

export interface GlobalPoolViewProps {
  snapshot: PoolSnapshot;
  poolLatencies: Record<string, LatencyState>;
  testingPool: boolean;
  onTestPoolNodes: (entries: GlobalPoolNode[]) => Promise<void>;
  onAddFromPool: (
    poolKeys: string[],
    targetProfileId: string,
    targetGroups: string[],
  ) => Promise<void>;
}

export interface GroupsShuttleViewProps {
  snapshot: PoolSnapshot;
  onSaveProfile: (profile: SplitProfile, desc?: string) => Promise<void>;
  onMixinGroups: (
    donorProfileId: string,
    groupNames: string[],
    populateNodes: boolean,
  ) => Promise<void>;
}

export interface RulesTableViewProps {
  snapshot: PoolSnapshot;
  onSaveProfile: (profile: SplitProfile, desc?: string) => Promise<void>;
  onMixinRules: (donorProfileId: string, ruleIds: string[]) => Promise<void>;
}

export interface BaseSettingsViewProps {
  snapshot: PoolSnapshot;
  isPortable?: boolean;
  onSaveProfile: (profile: SplitProfile, desc?: string) => Promise<void>;
  onUpdateSettings: (settings: DesktopSettings) => Promise<void>;
  onResetLanToken: () => Promise<void>;
  onDetectMihomo: () => Promise<void>;
  onReloadMihomo: () => Promise<void>;
}
