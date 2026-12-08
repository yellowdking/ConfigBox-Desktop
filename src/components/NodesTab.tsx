import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpToLine,
  Check,
  Copy,
  Edit3,
  FolderInput,
  Gauge,
  Globe,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import { formatError } from '../api';
import {
  formatSubscriptionUserinfo,
  isIpLiteral,
  type GlobalPoolNode,
  type LatencyState,
  type NodeSubscription,
  type NodesTabProps,
  type ProfileMeta,
  type ProxyGroupEntry,
  type ProxyNode,
  type SpeedtestMode,
  type SpeedtestSettings,
  type SpeedtestSort,
  type SplitProfile,
} from '../types';

type NodeSubTab = 0 | 1 | 2 | 3;

const PAGE_STEP = 150;

const DEFAULT_BASE_YAML = [
  'mixed-port: 7890',
  'allow-lan: false',
  'mode: rule',
  'log-level: info',
  'ipv6: true',
  'unified-delay: true',
  'tcp-concurrent: true',
].join('\n');

function shortId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  }
  return Math.random().toString(36).slice(2, 10);
}

function formatHostPort(server: string, port: number): string {
  const clean = server.trim();
  if (clean.includes(':') && !clean.startsWith('[')) {
    return `[${clean}]:${port}`;
  }
  return `${clean}:${port}`;
}

function formatTimestamp(ms: number): string {
  if (!ms || ms <= 0) return '未更新';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatYamlScalar(val: string, isName = false): string {
  const trimmed = val.trim();
  if (!trimmed) return '""';
  const first = trimmed[0];
  const specialChars = isName
    ? ['[', '{', '@', '`', '*', '&', '!', '%', '|', '>', '?', '-', ':', '#', ',', '"', "'"]
    : ['@', '`', '*', '&', '%', '[', '{', '"', "'"];
  const needsQuote =
    specialChars.includes(first) ||
    trimmed.includes(': ') ||
    trimmed.includes(' #') ||
    /^(true|false|null|~|\d+(\.\d+)?)$/i.test(trimmed);
  if (needsQuote) {
    const escaped = trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return trimmed;
}

function syncNodeRawYaml(node: ProxyNode): ProxyNode {
  const cleanName = node.name.trim() || '节点';
  const cleanServer = node.server.trim();
  const safeDialer =
    node.dialerProxy &&
    node.dialerProxy.trim() &&
    node.dialerProxy.trim() !== cleanName
      ? node.dialerProxy.trim()
      : null;
  const preservedOriginalDomain = isIpLiteral(cleanServer)
    ? node.originalDomain?.trim() && !isIpLiteral(node.originalDomain.trim())
      ? node.originalDomain.trim()
      : null
    : null;

  const raw = (node.rawYaml || '').trim();
  if (!raw || raw.startsWith('{')) {
    const lines = [
      `name: ${formatYamlScalar(cleanName, true)}`,
      `type: ${node.type}`,
      `server: ${formatYamlScalar(cleanServer)}`,
      `port: ${node.port}`,
      `udp: ${node.udp}`,
    ];
    if (safeDialer) {
      lines.push(`dialer-proxy: ${formatYamlScalar(safeDialer, true)}`);
    }
    return {
      ...node,
      name: cleanName,
      server: cleanServer,
      dialerProxy: safeDialer,
      originalDomain: preservedOriginalDomain,
      rawYaml: lines.join('\n'),
    };
  }

  const lines = raw.split(/\r?\n/);
  const updatedLines: string[] = [];
  let seenName = false;
  let seenServer = false;
  let seenPort = false;
  let seenUdp = false;

  for (const line of lines) {
    const isTopLevel = line.length > 0 && line[0] !== ' ' && line[0] !== '\t';
    if (isTopLevel) {
      if (/^name\s*:/.test(line)) {
        updatedLines.push(`name: ${formatYamlScalar(cleanName, true)}`);
        seenName = true;
        continue;
      }
      if (/^server\s*:/.test(line)) {
        updatedLines.push(`server: ${formatYamlScalar(cleanServer)}`);
        seenServer = true;
        continue;
      }
      if (/^port\s*:/.test(line)) {
        updatedLines.push(`port: ${node.port}`);
        seenPort = true;
        continue;
      }
      if (/^udp\s*:/.test(line)) {
        updatedLines.push(`udp: ${node.udp}`);
        seenUdp = true;
        continue;
      }
      if (/^dialer-proxy\s*:/.test(line)) {
        continue;
      }
    }
    updatedLines.push(line);
  }

  if (!seenName) updatedLines.unshift(`name: ${formatYamlScalar(cleanName, true)}`);
  if (!seenServer) updatedLines.push(`server: ${formatYamlScalar(cleanServer)}`);
  if (!seenPort) updatedLines.push(`port: ${node.port}`);
  if (!seenUdp) updatedLines.push(`udp: ${node.udp}`);
  if (safeDialer) {
    updatedLines.push(`dialer-proxy: ${formatYamlScalar(safeDialer, true)}`);
  }

  return {
    ...node,
    name: cleanName,
    server: cleanServer,
    dialerProxy: safeDialer,
    originalDomain: preservedOriginalDomain,
    rawYaml: updatedLines.join('\n'),
  };
}

function ensureUniqueName(candidate: string, existing: Set<string>): string {
  const base = candidate.trim() || '节点';
  if (!existing.has(base)) return base;
  let idx = 2;
  let next = `${base} (${idx})`;
  while (existing.has(next)) {
    idx += 1;
    next = `${base} (${idx})`;
  }
  return next;
}

function makeStarterProfile(initialNodes: ProxyNode[]): SplitProfile {
  const now = Date.now();
  const nodeNames = initialNodes.map((n) => n.name);
  const autoGroup: ProxyGroupEntry = {
    id: shortId(),
    name: '♻️ 自动测速',
    type: 'url-test',
    proxies: nodeNames.length > 0 ? nodeNames : ['DIRECT'],
    url: 'https://www.gstatic.com/generate_204',
    interval: 300,
    rawYaml: '',
    enabled: true,
  };
  const selectGroup: ProxyGroupEntry = {
    id: shortId(),
    name: '🚀 节点选择',
    type: 'select',
    proxies: ['♻️ 自动测速', ...nodeNames, 'DIRECT'],
    url: null,
    interval: null,
    rawYaml: '',
    enabled: true,
  };
  return {
    meta: {
      id: shortId(),
      name: '自建配置',
      subscriptionUrl: '',
      alias: '',
      createdAt: now,
      updatedAt: now,
      nodeCount: initialNodes.length,
      groupCount: 2,
      ruleCount: 3,
      relayBoundCount: 0,
      subscriptionCount: 0,
      isComposed: false,
      baseProfileName: '',
      subscriptionUserinfo: '',
    },
    baseConfigYaml: DEFAULT_BASE_YAML,
    proxies: initialNodes,
    proxyGroups: [selectGroup, autoGroup],
    rules: [
      { id: shortId(), type: 'GEOIP', payload: 'LAN', target: 'DIRECT', noResolve: true, enabled: true },
      { id: shortId(), type: 'GEOIP', payload: 'CN', target: 'DIRECT', noResolve: false, enabled: true },
      { id: shortId(), type: 'MATCH', payload: '', target: '🚀 节点选择', noResolve: false, enabled: true },
    ],
    ruleProvidersYaml: '',
    nodeSubscriptions: [],
  };
}

function useEscapeClose(active: boolean, onClose: () => void, disabled = false) {
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !disabled) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, onClose, disabled]);
}

const LATENCY_URL_PRESETS = [
  { label: 'Cloudflare', url: 'https://cp.cloudflare.com/generate_204' },
  { label: 'Google', url: 'https://www.gstatic.com/generate_204' },
] as const;

const DOWNLOAD_URL_PRESETS = [
  { label: 'Cloudflare', url: 'https://speed.cloudflare.com/__down?bytes=50000000' },
  {
    label: 'Google',
    url: 'https://dl.google.com/dl/android/studio/install/3.4.1.0/android-studio-ide-183.5522156-windows.exe',
  },
  { label: 'CacheFly', url: 'https://cachefly.cachefly.net/100mb.test' },
] as const;

const TIMEOUT_OPTIONS = [
  { label: '5s', value: 5000 },
  { label: '8s', value: 8000 },
  { label: '12s', value: 12000 },
] as const;

function shortErrorLabel(err?: string | null): string {
  if (!err) return '超时';
  if (err.includes('超时') || /timeout|timed out|deadline/i.test(err)) {
    return '超时';
  }
  return '失败';
}

function formatSpeedMBps(speedMBps: number): string {
  if (speedMBps >= 1) return `${speedMBps.toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(speedMBps * 1024))} KB/s`;
}

function nextSortMode(cur: SpeedtestSort): SpeedtestSort {
  if (cur === 'default') return 'latency';
  if (cur === 'latency') return 'speed';
  return 'default';
}

function sortModeLabel(cur: SpeedtestSort): string {
  if (cur === 'latency') return '按延迟';
  if (cur === 'speed') return '按速率';
  return '排序';
}

function sortItemsBySpeedtest<T>(
  items: T[],
  getLat: (item: T) => LatencyState | undefined,
  mode: SpeedtestSort,
): T[] {
  if (mode === 'default') return items;
  return items
    .map((item, idx) => ({ item, idx, lat: getLat(item) }))
    .sort((a, b) => {
      if (mode === 'latency') {
        const la = a.lat?.latencyMs;
        const lb = b.lat?.latencyMs;
        const va =
          typeof la === 'number' && la >= 0 ? la : Number.MAX_SAFE_INTEGER;
        const vb =
          typeof lb === 'number' && lb >= 0 ? lb : Number.MAX_SAFE_INTEGER;
        return va !== vb ? va - vb : a.idx - b.idx;
      }
      const sa = a.lat?.speedMBps;
      const sb = b.lat?.speedMBps;
      const va = typeof sa === 'number' && sa > 0 ? sa : -1;
      const vb = typeof sb === 'number' && sb > 0 ? sb : -1;
      if (va !== vb) return vb - va;
      const la = a.lat?.latencyMs;
      const lb = b.lat?.latencyMs;
      const da =
        typeof la === 'number' && la >= 0 ? la : Number.MAX_SAFE_INTEGER;
      const db =
        typeof lb === 'number' && lb >= 0 ? lb : Number.MAX_SAFE_INTEGER;
      return da !== db ? da - db : a.idx - b.idx;
    })
    .map((x) => x.item);
}

function LatencyChip({
  latency,
  onClick,
}: {
  latency?: LatencyState;
  onClick: (e: React.MouseEvent) => void;
}) {
  const testingLatencyStage = Boolean(
    latency?.testing && latency?.phase !== 'speed' && latency?.phase !== 'done',
  );

  if (testingLatencyStage) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="px-2 py-0.5 rounded font-mono tabular-nums text-[12px] font-semibold bg-[#007AFF]/12 text-[#0062CC] inline-flex items-center gap-1 shrink-0 transition-colors"
      >
        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
        <span>测速中</span>
      </button>
    );
  }

  let label = '测速';
  let cls = 'bg-slate-100 text-[#334B68] hover:bg-[#007AFF]/12 hover:text-[#0062CC]';
  let tip: string | undefined;

  if (typeof latency?.latencyMs === 'number') {
    const ms = latency.latencyMs;
    label = `${ms}ms`;
    if (ms < 150) {
      cls = 'bg-[#ECFDF5] text-[#059669] hover:bg-emerald-100';
    } else if (ms < 400) {
      cls = 'bg-[#FEF3C7] text-[#D97706] hover:bg-amber-100';
    } else {
      cls = 'bg-[#FEE2E2] text-[#DC2626] hover:bg-rose-100';
    }
  } else if (latency?.error) {
    label = shortErrorLabel(latency.error);
    cls = 'bg-[#FEE2E2] text-[#DC2626] hover:bg-rose-100';
    tip = latency.error;
  }

  return (
    <button
      type="button"
      title={tip}
      onClick={onClick}
      className={`px-2 py-0.5 rounded font-mono tabular-nums text-[12px] font-semibold transition-colors shrink-0 ${cls}`}
    >
      {label}
    </button>
  );
}

function SpeedChip({
  latency,
  onClick,
}: {
  latency?: LatencyState;
  onClick: (e: React.MouseEvent) => void;
}) {
  const testingSpeedStage = Boolean(
    latency?.testing && latency?.phase === 'speed',
  );
  const speed = latency?.speedMBps;

  if (testingSpeedStage) {
    const liveLabel =
      typeof speed === 'number' && speed > 0
        ? `↓ ${formatSpeedMBps(speed)}`
        : '测带宽';
    return (
      <button
        type="button"
        onClick={onClick}
        className="px-2 py-0.5 rounded font-mono tabular-nums text-[12px] font-semibold bg-[#007AFF]/12 text-[#0062CC] inline-flex items-center gap-1 shrink-0 transition-colors"
      >
        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
        <span>{liveLabel}</span>
      </button>
    );
  }

  if (typeof speed !== 'number' || speed <= 0) {
    return null;
  }

  let cls = 'bg-[#FEF3C7] text-[#D97706] hover:bg-amber-100';
  if (speed >= 5) {
    cls = 'bg-[#ECFDF5] text-[#059669] hover:bg-emerald-100';
  } else if (speed >= 1) {
    cls = 'bg-[#007AFF]/12 text-[#0062CC] hover:bg-sky-100';
  }

  const downMbps =
    typeof latency?.downMbps === 'number' ? latency.downMbps : speed * 8;

  return (
    <button
      type="button"
      title={`${downMbps.toFixed(1)} Mbps`}
      onClick={onClick}
      className={`px-2 py-0.5 rounded font-mono tabular-nums text-[12px] font-semibold transition-colors shrink-0 ${cls}`}
    >
      ↓ {formatSpeedMBps(speed)}
    </button>
  );
}

function EgressIpChip({
  egressIp,
  onCopy,
}: {
  egressIp?: string | null;
  onCopy: (ip: string) => void;
}) {
  const ip = egressIp?.trim();
  if (!ip) return null;

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onCopy(ip);
      }}
      className="px-2 py-0.5 rounded bg-[#F8FAFC] hover:bg-slate-100 border border-[#E2E8F0] font-mono tabular-nums text-[12px] text-[#334B68] transition-colors shrink-0"
    >
      出口 {ip}
    </button>
  );
}

function SpeedtestModePill({
  mode,
  onChange,
}: {
  mode: SpeedtestMode;
  onChange: (mode: SpeedtestMode) => void;
}) {
  const items: Array<{ key: SpeedtestMode; label: string }> = [
    { key: 'latency', label: '真连接' },
    { key: 'full', label: '测带宽' },
    { key: 'tcping', label: 'TCP' },
  ];
  return (
    <div className="h-8 p-0.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] inline-flex items-center">
      {items.map((item) => {
        const active = mode === item.key;
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => onChange(item.key)}
            className={`h-7 px-2.5 rounded-md text-[12px] transition-colors ${
              active
                ? 'bg-white text-[#0062CC] font-semibold shadow-sm'
                : 'text-[#334B68] hover:text-[#0B192E] font-medium'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

function SpeedtestSettingsPopover({
  mode,
  settings,
  onChange,
}: {
  mode: SpeedtestMode;
  settings: SpeedtestSettings;
  onChange: (patch: Partial<SpeedtestSettings>) => void;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        title="测速设置"
        onClick={() => setOpen((v) => !v)}
        className={`h-8 w-8 rounded-lg border inline-flex items-center justify-center transition-colors ${
          open
            ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
            : 'bg-white text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] border-[#E2E8F0]'
        }`}
      >
        <SlidersHorizontal className="w-3.5 h-3.5" />
      </button>

      {open && (
        <div className="absolute right-0 top-9 z-30 w-72 bg-white border border-[#E2E8F0] rounded-xl shadow-lg p-3.5 space-y-3">
          {/* 并发流 */}
          <div className="space-y-1.5">
            <div
              className={`text-[12px] font-medium ${
                mode === 'full' ? 'text-[#0062CC]' : 'text-[#334B68]'
              }`}
            >
              并发流
            </div>
            <div className="grid grid-cols-2 gap-1.5 p-0.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
              {(
                [
                  { threads: 1, label: '单线程' },
                  { threads: 8, label: '多线程' },
                ] as const
              ).map((opt) => {
                const sel =
                  (opt.threads === 1 && settings.threads === 1) ||
                  (opt.threads === 8 && settings.threads !== 1);
                return (
                  <button
                    key={opt.threads}
                    type="button"
                    onClick={() => onChange({ threads: opt.threads })}
                    className={`h-7 rounded-md text-[12px] transition-colors ${
                      sel
                        ? 'bg-white text-[#0062CC] font-semibold shadow-sm'
                        : 'text-[#334B68] hover:text-[#0B192E] font-medium'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 延迟地址 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-[#334B68]">
                延迟地址
              </span>
              <div className="flex items-center gap-1">
                {LATENCY_URL_PRESETS.map((preset) => {
                  const sel = settings.latencyUrl === preset.url;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => onChange({ latencyUrl: preset.url })}
                      className={`px-2 py-0.5 rounded text-[12px] font-medium border transition-colors ${
                        sel
                          ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                          : 'bg-[#F8FAFC] text-[#334B68] border-[#E2E8F0] hover:text-[#0B192E]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <input
              type="text"
              value={settings.latencyUrl}
              onChange={(e) => onChange({ latencyUrl: e.target.value })}
              placeholder="https://..."
              className="w-full h-7 px-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] text-[#0B192E] focus:outline-none focus:border-[#007AFF] focus:bg-white"
            />
          </div>

          {/* 测速地址 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-[#334B68]">
                测速地址
              </span>
              <div className="flex items-center gap-1">
                {DOWNLOAD_URL_PRESETS.map((preset) => {
                  const sel = settings.downloadUrl === preset.url;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => onChange({ downloadUrl: preset.url })}
                      className={`px-1.5 py-0.5 rounded text-[12px] font-medium border transition-colors ${
                        sel
                          ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                          : 'bg-[#F8FAFC] text-[#334B68] border-[#E2E8F0] hover:text-[#0B192E]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <input
              type="text"
              value={settings.downloadUrl}
              onChange={(e) => onChange({ downloadUrl: e.target.value })}
              placeholder="https://..."
              className="w-full h-7 px-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] text-[#0B192E] focus:outline-none focus:border-[#007AFF] focus:bg-white"
            />
          </div>

          {/* 超时 */}
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#334B68]">超时</div>
            <div className="grid grid-cols-3 gap-1.5 p-0.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
              {TIMEOUT_OPTIONS.map((opt) => {
                const sel = settings.timeoutMs === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChange({ timeoutMs: opt.value })}
                    className={`h-7 rounded-md font-mono tabular-nums text-[12px] transition-colors ${
                      sel
                        ? 'bg-white text-[#0062CC] font-semibold shadow-sm'
                        : 'text-[#334B68] hover:text-[#0B192E] font-medium'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function NodesTab({
  snapshot,
  latencies,
  testingLatency,
  latencyProgress,
  poolLatencies,
  testingPool,
  poolProgress,
  speedtestMode,
  speedtestSettings,
  onChangeSpeedtestMode,
  onChangeSpeedtestSettings,
  onCancelSpeedtest,
  onSaveProfile,
  onSaveProfileWithUndo,
  onTestNodes,
  onTestPoolNodes,
  onResolveDomain,
  onConvertDomainToIp,
  onRestoreDomain,
  onTransferNodes,
  onAddFromPool,
  onParseRawYaml,
  onPatchNodeRawYaml,
  onExportUris,
  onUpsertSub,
  onRefreshSub,
  onRefreshAllSubs,
  onDeleteSub,
  onNotify,
}: NodesTabProps) {
  const active = snapshot.activeProfile;
  const activeId = active?.meta.id ?? '';
  const activeName = active?.meta.name ?? '自建配置';
  const proxies = active?.proxies ?? [];
  const nodeSubscriptions = active?.nodeSubscriptions ?? [];
  const proxyGroups = active?.proxyGroups ?? [];
  const pool = snapshot.globalNodePool;

  const [subTab, setSubTab] = useState<NodeSubTab>(0);

  // Sub-tab 0: Current Nodes state
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFilter, setSelectedFilter] = useState('全部');
  const [nodeSort, setNodeSort] = useState<SpeedtestSort>('default');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);
  const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());

  // Modals in Sub-tab 0
  const [showAddNodeModal, setShowAddNodeModal] = useState(false);
  const [editingNode, setEditingNode] = useState<ProxyNode | null>(null);
  const [transferringNodes, setTransferringNodes] = useState<ProxyNode[] | null>(null);
  const [showImportFromProfile, setShowImportFromProfile] = useState(false);
  const [showDomainConfirm, setShowDomainConfirm] = useState(false);
  const [showRestoreDomainConfirm, setShowRestoreDomainConfirm] = useState(false);
  const [showCleanFailedConfirm, setShowCleanFailedConfirm] = useState(false);
  const [showBatchGroupModal, setShowBatchGroupModal] = useState(false);
  const [showBatchRenameModal, setShowBatchRenameModal] = useState(false);

  // Sub-tab 1: Global Pool state
  const [poolSearch, setPoolSearch] = useState('');
  const [poolSourceFilter, setPoolSourceFilter] = useState('全部来源');
  const [poolProtoFilter, setPoolProtoFilter] = useState('全部协议');
  const [poolSort, setPoolSort] = useState<SpeedtestSort>('default');
  const [selectedPoolKeys, setSelectedPoolKeys] = useState<Set<string>>(new Set());
  const [poolVisibleLimit, setPoolVisibleLimit] = useState(PAGE_STEP);
  const [showPoolTargetGroups, setShowPoolTargetGroups] = useState(false);

  // Sub-tab 2: Node Subscriptions state
  const [showSubModal, setShowSubModal] = useState(false);
  const [editingSub, setEditingSub] = useState<NodeSubscription | null>(null);
  const [deletingSub, setDeletingSub] = useState<NodeSubscription | null>(null);
  const [subBusy, setSubBusy] = useState(false);
  const [refreshingSubId, setRefreshingSubId] = useState<string | null>(null);

  // Sub-tab 3: Relay Binding state
  const [bindRelayInitialExits, setBindRelayInitialExits] = useState<string[] | null>(null);
  const [selectedRelayIds, setSelectedRelayIds] = useState<Set<string>>(new Set());
  const [showBatchRebindModal, setShowBatchRebindModal] = useState(false);

  const nodeSearchRef = useRef<HTMLInputElement>(null);
  const poolSearchRef = useRef<HTMLInputElement>(null);
  const lastClickedNodeIdRef = useRef<string | null>(null);
  const lastClickedRelayIdRef = useRef<string | null>(null);

  useEffect(() => {
    setVisibleLimit(PAGE_STEP);
  }, [activeId, searchQuery, selectedFilter]);

  useEffect(() => {
    setSelectedNodeIds(new Set());
    setSelectedRelayIds(new Set());
    lastClickedNodeIdRef.current = null;
    lastClickedRelayIdRef.current = null;
  }, [activeId]);

  useEffect(() => {
    const validIds = new Set(proxies.map((n) => n.id));
    setSelectedNodeIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
    const validRelayIds = new Set(
      proxies.filter((n) => Boolean(n.dialerProxy?.trim())).map((n) => n.id),
    );
    setSelectedRelayIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (validRelayIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [proxies]);

  const anyModalOpen = Boolean(
    showAddNodeModal ||
      editingNode ||
      transferringNodes ||
      showImportFromProfile ||
      showDomainConfirm ||
      showRestoreDomainConfirm ||
      showCleanFailedConfirm ||
      showBatchGroupModal ||
      showBatchRenameModal ||
      showPoolTargetGroups ||
      showSubModal ||
      deletingSub ||
      bindRelayInitialExits !== null ||
      showBatchRebindModal,
  );

  useEffect(() => {
    if (anyModalOpen || (subTab !== 0 && subTab !== 1)) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        const ref = subTab === 0 ? nodeSearchRef : poolSearchRef;
        ref.current?.focus();
        ref.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [anyModalOpen, subTab]);

  useEscapeClose(showCleanFailedConfirm, () => setShowCleanFailedConfirm(false));
  useEscapeClose(showDomainConfirm, () => setShowDomainConfirm(false));
  useEscapeClose(showRestoreDomainConfirm, () => setShowRestoreDomainConfirm(false));
  useEscapeClose(Boolean(deletingSub), () => setDeletingSub(null));

  const otherProfiles = useMemo(
    () => snapshot.profiles.filter((p) => p.id !== activeId),
    [snapshot.profiles, activeId],
  );

  const otherFullProfiles = useMemo(
    () => snapshot.allProfiles.filter((p) => p.meta.id !== activeId),
    [snapshot.allProfiles, activeId],
  );

  const domainNodes = useMemo(
    () => proxies.filter((n) => !isIpLiteral(n.server)),
    [proxies],
  );

  const restorableNodes = useMemo(
    () => proxies.filter((n) => isIpLiteral(n.server) && Boolean(n.originalDomain?.trim())),
    [proxies],
  );

  const relayedNodes = useMemo(
    () => proxies.filter((n) => Boolean(n.dialerProxy?.trim())),
    [proxies],
  );

  const enabledGroupNames = useMemo(
    () => new Set(proxyGroups.filter((g) => g.enabled).map((g) => g.name)),
    [proxyGroups],
  );

  const disabledGroupNames = useMemo(
    () => new Set(proxyGroups.filter((g) => !g.enabled).map((g) => g.name)),
    [proxyGroups],
  );

  const proxyNameSet = useMemo(
    () => new Set(proxies.map((n) => n.name)),
    [proxies],
  );

  const existingEndpointKeys = useMemo(
    () =>
      new Set(
        proxies.map(
          (n) => `${n.type.toLowerCase()}|${n.server.toLowerCase()}|${n.port}`,
        ),
      ),
    [proxies],
  );

  const getRelayStatus = (
    dialerProxy: string | null | undefined,
    nodeName: string,
  ): 'ok' | 'disabled' | 'missing' | null => {
    const target = dialerProxy?.trim();
    if (!target) return null;
    if (disabledGroupNames.has(target)) return 'disabled';
    if (
      target === nodeName ||
      (!enabledGroupNames.has(target) && !proxyNameSet.has(target))
    ) {
      return 'missing';
    }
    return 'ok';
  };

  const subNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of nodeSubscriptions) {
      map.set(s.id, s.name);
    }
    return map;
  }, [nodeSubscriptions]);

  const subIdByFilterLabel = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of nodeSubscriptions) {
      map.set(`订阅:${s.name}`, s.id);
    }
    return map;
  }, [nodeSubscriptions]);

  const filterChips = useMemo(() => {
    const list: string[] = ['全部', '已中转'];
    if (restorableNodes.length > 0) {
      list.push('已转IP');
    }
    list.push('自定义');
    for (const s of nodeSubscriptions) {
      list.push(`订阅:${s.name}`);
    }
    const protos = Array.from(
      new Set(proxies.map((n) => n.type.toUpperCase())),
    ).sort();
    list.push(...protos);
    return list;
  }, [proxies, nodeSubscriptions, restorableNodes.length]);

  const effectiveFilter = filterChips.includes(selectedFilter) ? selectedFilter : '全部';

  const copyEgressIp = (ip: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard
        .writeText(ip)
        .then(() => onNotify('已复制出口 IP'))
        .catch(() => {});
    }
  };

  const copyNodeUris = async (nodes: ProxyNode[]) => {
    if (nodes.length === 0) return;
    const uris = await onExportUris(nodes);
    if (uris.length === 0) {
      onNotify('暂无可导出的链接', true);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(uris.join('\n'));
        onNotify(
          uris.length === 1 ? '已复制节点链接' : `已复制 ${uris.length} 条链接`,
        );
      } catch {
        onNotify('复制失败', true);
      }
    }
  };

  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const base = proxies.filter((node) => {
      let matchFilter = true;
      if (effectiveFilter === '已中转') {
        matchFilter = Boolean(node.dialerProxy?.trim());
      } else if (effectiveFilter === '已转IP') {
        matchFilter = isIpLiteral(node.server) && Boolean(node.originalDomain?.trim());
      } else if (effectiveFilter === '自定义') {
        matchFilter = node.source === 'CUSTOM';
      } else if (subIdByFilterLabel.has(effectiveFilter)) {
        matchFilter = node.subscriptionId === subIdByFilterLabel.get(effectiveFilter);
      } else if (effectiveFilter !== '全部') {
        matchFilter = node.type.toUpperCase() === effectiveFilter;
      }
      if (!matchFilter) return false;
      if (!q) return true;
      return (
        node.name.toLowerCase().includes(q) ||
        node.server.toLowerCase().includes(q) ||
        `${node.server}:${node.port}`.toLowerCase().includes(q) ||
        Boolean(node.originalDomain?.toLowerCase().includes(q))
      );
    });
    return sortItemsBySpeedtest(base, (n) => latencies[n.id], nodeSort);
  }, [proxies, searchQuery, effectiveFilter, subIdByFilterLabel, nodeSort, latencies]);

  const selectedNodes = useMemo(
    () => proxies.filter((n) => selectedNodeIds.has(n.id)),
    [proxies, selectedNodeIds],
  );

  const selectedDomainIds = useMemo(
    () => selectedNodes.filter((n) => !isIpLiteral(n.server)).map((n) => n.id),
    [selectedNodes],
  );

  const selectedRestorableIds = useMemo(
    () =>
      selectedNodes
        .filter((n) => isIpLiteral(n.server) && Boolean(n.originalDomain?.trim()))
        .map((n) => n.id),
    [selectedNodes],
  );

  const failedFilteredNodes = useMemo(
    () =>
      filteredNodes.filter((n) => {
        const lat = latencies[n.id];
        return Boolean(
          lat &&
            !lat.testing &&
            lat.error &&
            typeof lat.latencyMs !== 'number',
        );
      }),
    [filteredNodes, latencies],
  );

  const groupNames = useMemo(() => proxyGroups.map((g) => g.name), [proxyGroups]);

  const entryCandidates = useMemo(
    () => [...proxyGroups.map((g) => g.name), ...proxies.map((n) => n.name)],
    [proxyGroups, proxies],
  );

  // Pool filters
  const poolSources = useMemo(
    () => ['全部来源', ...Array.from(new Set(pool.map((e) => e.originProfileName)))],
    [pool],
  );
  const poolProtocols = useMemo(
    () => [
      '全部协议',
      ...Array.from(new Set(pool.map((e) => e.node.type.toUpperCase()))).sort(),
    ],
    [pool],
  );
  const effectivePoolSource = poolSources.includes(poolSourceFilter)
    ? poolSourceFilter
    : '全部来源';
  const effectivePoolProto = poolProtocols.includes(poolProtoFilter)
    ? poolProtoFilter
    : '全部协议';

  const filteredPool = useMemo(() => {
    const q = poolSearch.trim().toLowerCase();
    const base = pool.filter((entry) => {
      if (
        effectivePoolSource !== '全部来源' &&
        entry.originProfileName !== effectivePoolSource
      ) {
        return false;
      }
      if (
        effectivePoolProto !== '全部协议' &&
        entry.node.type.toUpperCase() !== effectivePoolProto
      ) {
        return false;
      }
      if (!q) return true;
      return (
        entry.node.name.toLowerCase().includes(q) ||
        entry.node.server.toLowerCase().includes(q) ||
        entry.originProfileName.toLowerCase().includes(q)
      );
    });
    return sortItemsBySpeedtest(
      base,
      (e) => poolLatencies[e.key] ?? poolLatencies[e.node.id],
      poolSort,
    );
  }, [
    pool,
    poolSearch,
    effectivePoolSource,
    effectivePoolProto,
    poolSort,
    poolLatencies,
  ]);

  const selectedPoolEntries = useMemo(
    () => pool.filter((e) => selectedPoolKeys.has(e.key)),
    [pool, selectedPoolKeys],
  );

  const connectedPoolEntries = useMemo(
    () =>
      filteredPool.filter((e) => {
        const lat = poolLatencies[e.key] ?? poolLatencies[e.node.id];
        return Boolean(
          lat && !lat.testing && typeof lat.latencyMs === 'number',
        );
      }),
    [filteredPool, poolLatencies],
  );

  // Selection helpers
  const toggleRangeSelect = (
    items: ProxyNode[],
    nodeId: string,
    shiftKey: boolean,
    lastRef: React.MutableRefObject<string | null>,
    setter: React.Dispatch<React.SetStateAction<Set<string>>>,
  ) => {
    if (shiftKey && lastRef.current) {
      const a = items.findIndex((n) => n.id === lastRef.current);
      const b = items.findIndex((n) => n.id === nodeId);
      if (a >= 0 && b >= 0) {
        const [start, end] = a <= b ? [a, b] : [b, a];
        setter((prev) => {
          const next = new Set(prev);
          for (let i = start; i <= end; i += 1) {
            next.add(items[i].id);
          }
          return next;
        });
        lastRef.current = nodeId;
        return;
      }
    }
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
    lastRef.current = nodeId;
  };

  // Flow-map safe patch helper
  const patchNodeSafely = async (
    node: ProxyNode,
    fields: {
      name?: string;
      server?: string;
      port?: number;
      udp?: boolean;
      dialerProxy?: string | null;
    },
  ): Promise<ProxyNode> => {
    const nextName = fields.name ?? node.name;
    const nextServer = fields.server ?? node.server;
    const nextPort = fields.port ?? node.port;
    const nextUdp = fields.udp ?? node.udp;
    const nextDialer =
      fields.dialerProxy !== undefined ? fields.dialerProxy : (node.dialerProxy ?? null);
    return onPatchNodeRawYaml(
      node,
      nextName,
      nextServer,
      nextPort,
      nextUdp,
      nextDialer,
    );
  };

  // Node mutations
  const handleMoveNode = async (
    nodeId: string,
    mode: 'up' | 'down' | 'top' | 'bottom',
  ) => {
    if (!active) return;
    const idx = active.proxies.findIndex((n) => n.id === nodeId);
    if (idx < 0) return;
    const targetIdx =
      mode === 'top'
        ? 0
        : mode === 'bottom'
          ? active.proxies.length - 1
          : mode === 'up'
            ? idx - 1
            : idx + 1;
    if (targetIdx < 0 || targetIdx >= active.proxies.length || targetIdx === idx) {
      return;
    }
    const nextProxies = [...active.proxies];
    const [moved] = nextProxies.splice(idx, 1);
    nextProxies.splice(targetIdx, 0, moved);
    await onSaveProfile({ ...active, proxies: nextProxies });
  };

  const deleteNodesByIds = async (ids: Set<string>, undoMsg: string) => {
    if (!active || ids.size === 0) return false;
    const removedNames = new Set(
      active.proxies.filter((n) => ids.has(n.id)).map((n) => n.name),
    );
    if (removedNames.size === 0) return false;

    const kept = active.proxies.filter((n) => !ids.has(n.id));
    let nextProxies: ProxyNode[];
    try {
      nextProxies = await Promise.all(
        kept.map((n) =>
          n.dialerProxy && removedNames.has(n.dialerProxy)
            ? patchNodeSafely(n, { dialerProxy: null })
            : Promise.resolve(n),
        ),
      );
    } catch (err) {
      onNotify(formatError(err), true);
      return false;
    }

    const nextGroups = active.proxyGroups.map((g) => ({
      ...g,
      proxies: g.proxies.filter((m) => !removedNames.has(m)),
    }));
    const nextSubs = active.nodeSubscriptions.map((s) => ({
      ...s,
      nodeCount: nextProxies.filter((n) => n.subscriptionId === s.id).length,
    }));
    return onSaveProfileWithUndo(
      active,
      {
        ...active,
        proxies: nextProxies,
        proxyGroups: nextGroups,
        nodeSubscriptions: nextSubs,
      },
      undoMsg,
    );
  };

  const handleDeleteNode = async (nodeId: string) => {
    await deleteNodesByIds(new Set([nodeId]), '已删除节点');
  };

  const handleBatchDeleteNodes = async () => {
    const count = selectedNodeIds.size;
    const ok = await deleteNodesByIds(selectedNodeIds, `已删除 ${count} 个节点`);
    if (ok) setSelectedNodeIds(new Set());
  };

  const handleUnbindRelay = async (nodeId: string) => {
    if (!active) return;
    try {
      const nextProxies = await Promise.all(
        active.proxies.map((n) =>
          n.id === nodeId
            ? patchNodeSafely(n, { dialerProxy: null })
            : Promise.resolve(n),
        ),
      );
      const ok = await onSaveProfileWithUndo(
        active,
        { ...active, proxies: nextProxies },
        '已解绑中转',
      );
      if (ok) {
        setSelectedRelayIds((prev) => {
          const next = new Set(prev);
          next.delete(nodeId);
          return next;
        });
      }
    } catch (err) {
      onNotify(formatError(err), true);
    }
  };

  const handleBatchUnbindRelays = async () => {
    if (!active || selectedRelayIds.size === 0) return;
    const count = selectedRelayIds.size;
    try {
      const nextProxies = await Promise.all(
        active.proxies.map((n) =>
          selectedRelayIds.has(n.id)
            ? patchNodeSafely(n, { dialerProxy: null })
            : Promise.resolve(n),
        ),
      );
      const ok = await onSaveProfileWithUndo(
        active,
        { ...active, proxies: nextProxies },
        `已解绑 ${count} 个中转`,
      );
      if (ok) setSelectedRelayIds(new Set());
    } catch (err) {
      onNotify(formatError(err), true);
    }
  };

  const handleBindRelay = async (
    entryProxy: string,
    exitIds: string[],
    msgPrefix = '已绑定',
  ): Promise<boolean> => {
    if (!active || !entryProxy.trim() || exitIds.length === 0) return false;
    const idSet = new Set(exitIds);
    try {
      const nextProxies = await Promise.all(
        active.proxies.map((n) =>
          idSet.has(n.id) && n.name !== entryProxy
            ? patchNodeSafely(n, { dialerProxy: entryProxy })
            : Promise.resolve(n),
        ),
      );
      const ok = await onSaveProfile({ ...active, proxies: nextProxies });
      if (ok) onNotify(`${msgPrefix} ${exitIds.length} 个节点`);
      return ok;
    } catch (err) {
      onNotify(formatError(err), true);
      return false;
    }
  };

  const handleBatchAssignGroups = async (
    targetGroups: string[],
    addMode: boolean,
  ): Promise<boolean> => {
    if (!active || selectedNodeIds.size === 0 || targetGroups.length === 0) {
      return false;
    }
    const groupSet = new Set(targetGroups);
    const chosenNames = active.proxies
      .filter((n) => selectedNodeIds.has(n.id))
      .map((n) => n.name);
    const chosenNameSet = new Set(chosenNames);

    const nextGroups = active.proxyGroups.map((g) => {
      if (!groupSet.has(g.name)) return g;
      if (addMode) {
        return {
          ...g,
          proxies: Array.from(new Set([...g.proxies, ...chosenNames])),
        };
      }
      return {
        ...g,
        proxies: g.proxies.filter((m) => !chosenNameSet.has(m)),
      };
    });

    const ok = await onSaveProfile({ ...active, proxyGroups: nextGroups });
    if (ok) {
      onNotify(
        `已${addMode ? '加入' : '移出'} ${targetGroups.length} 个策略组`,
      );
    }
    return ok;
  };

  const handleBatchRenameNodes = async (
    prefix: string,
    findText: string,
    replaceText: string,
  ): Promise<boolean> => {
    if (!active || selectedNodeIds.size === 0) return false;
    const unselectedNames = new Set(
      active.proxies
        .filter((n) => !selectedNodeIds.has(n.id))
        .map((n) => n.name),
    );
    const usedNames = new Set(unselectedNames);
    const renameMap = new Map<string, string>();
    const pendingPatches: Array<{ node: ProxyNode; newName: string }> = [];

    for (const n of active.proxies) {
      if (!selectedNodeIds.has(n.id)) continue;
      let candidate = n.name;
      if (findText) {
        candidate = candidate.split(findText).join(replaceText);
      }
      if (prefix) {
        candidate = `${prefix}${candidate}`;
      }
      const unique = ensureUniqueName(candidate, usedNames);
      usedNames.add(unique);
      if (unique !== n.name) {
        renameMap.set(n.name, unique);
      }
      pendingPatches.push({ node: n, newName: unique });
    }

    if (renameMap.size === 0) {
      onNotify('名称无变化');
      return true;
    }

    const patchById = new Map<string, string>(
      pendingPatches.map((p) => [p.node.id, p.newName]),
    );

    try {
      const nextProxies = await Promise.all(
        active.proxies.map((n) => {
          const newName = patchById.get(n.id);
          const mappedDialer =
            n.dialerProxy && renameMap.has(n.dialerProxy)
              ? renameMap.get(n.dialerProxy)!
              : n.dialerProxy ?? null;
          if (newName !== undefined || mappedDialer !== (n.dialerProxy ?? null)) {
            return patchNodeSafely(n, {
              name: newName ?? n.name,
              dialerProxy: mappedDialer,
            });
          }
          return Promise.resolve(n);
        }),
      );

      const nextGroups = active.proxyGroups.map((g) => ({
        ...g,
        proxies: g.proxies.map((m) => renameMap.get(m) ?? m),
      }));

      const ok = await onSaveProfile({
        ...active,
        proxies: nextProxies,
        proxyGroups: nextGroups,
      });
      if (ok) onNotify(`已重命名 ${renameMap.size} 个节点`);
      return ok;
    } catch (err) {
      onNotify(formatError(err), true);
      return false;
    }
  };

  const handleAddParsedNodes = async (
    rawText: string,
    targetGroups: string[],
  ): Promise<boolean> => {
    let parsed: ProxyNode[];
    try {
      parsed = await onParseRawYaml(rawText);
    } catch (err) {
      onNotify(formatError(err), true);
      return false;
    }
    if (parsed.length === 0) {
      onNotify('未识别到有效节点', true);
      return false;
    }

    if (!active) {
      const existingNames = new Set<string>();
      const prepared = parsed.map((n) => {
        const uniqueName = ensureUniqueName(n.name, existingNames);
        existingNames.add(uniqueName);
        return syncNodeRawYaml({
          ...n,
          id: shortId(),
          name: uniqueName,
          source: 'CUSTOM',
          subscriptionId: null,
        });
      });
      const starter = makeStarterProfile(prepared);
      const ok = await onSaveProfile(starter);
      if (ok) onNotify(`已添加 ${prepared.length} 个节点`);
      return ok;
    }

    const existingNames = new Set(active.proxies.map((n) => n.name));
    const addedNames: string[] = [];
    const prepared = parsed.map((n) => {
      const uniqueName = ensureUniqueName(n.name, existingNames);
      existingNames.add(uniqueName);
      addedNames.push(uniqueName);
      return syncNodeRawYaml({
        ...n,
        id: shortId(),
        name: uniqueName,
        source: 'CUSTOM',
        subscriptionId: null,
      });
    });

    const groupSet = new Set(targetGroups);
    const nextGroups = active.proxyGroups.map((g) => {
      if (!groupSet.has(g.name)) return g;
      const merged = Array.from(new Set([...g.proxies, ...addedNames]));
      return { ...g, proxies: merged };
    });

    const ok = await onSaveProfile({
      ...active,
      proxies: [...prepared, ...active.proxies],
      proxyGroups: nextGroups,
    });
    if (ok) onNotify(`已添加 ${prepared.length} 个节点`);
    return ok;
  };

  const handleImportNodesFromOtherProfile = async (
    donor: SplitProfile,
    nodeIds: string[],
    targetGroups: string[],
  ): Promise<boolean> => {
    if (!active || nodeIds.length === 0) return false;
    const idSet = new Set(nodeIds);
    const picked = donor.proxies.filter((n) => idSet.has(n.id));
    if (picked.length === 0) return false;

    const existingNames = new Set(active.proxies.map((n) => n.name));
    const addedNames: string[] = [];
    const copied = picked.map((n) => {
      const uniqueName = ensureUniqueName(n.name, existingNames);
      existingNames.add(uniqueName);
      addedNames.push(uniqueName);
      return syncNodeRawYaml({
        ...n,
        id: shortId(),
        name: uniqueName,
        source: 'SUBSCRIPTION',
        subscriptionId: null,
        originProfileId: donor.meta.id,
        originProfileName: donor.meta.name,
      });
    });

    const groupSet = new Set(targetGroups);
    const nextGroups = active.proxyGroups.map((g) => {
      if (!groupSet.has(g.name)) return g;
      return { ...g, proxies: Array.from(new Set([...g.proxies, ...addedNames])) };
    });

    const ok = await onSaveProfile({
      ...active,
      proxies: [...copied, ...active.proxies],
      proxyGroups: nextGroups,
    });
    if (ok) onNotify(`已引入 ${copied.length} 个节点`);
    return ok;
  };

  const applyGroupMemberships = (
    groups: ProxyGroupEntry[],
    oldName: string,
    newName: string,
    selectedGroups: Set<string>,
  ): ProxyGroupEntry[] => {
    return groups.map((g) => {
      const wantsMember = selectedGroups.has(g.name);
      const cleaned = g.proxies
        .map((m) => (m === oldName ? newName : m))
        .filter((m, i, arr) => arr.indexOf(m) === i);
      if (wantsMember) {
        if (!cleaned.includes(newName)) {
          return { ...g, proxies: [...cleaned, newName] };
        }
        return { ...g, proxies: cleaned };
      }
      return {
        ...g,
        proxies: cleaned.filter((m) => m !== newName && m !== oldName),
      };
    });
  };

  const handleSaveEditedNodeBasic = async (
    original: ProxyNode,
    patch: {
      name: string;
      server: string;
      port: number;
      udp: boolean;
      dialerProxy: string | null;
      selectedGroups: Set<string>;
    },
  ): Promise<boolean> => {
    if (!active) return false;
    const otherNames = new Set(
      active.proxies.filter((n) => n.id !== original.id).map((n) => n.name),
    );
    const finalName = ensureUniqueName(patch.name.trim() || original.name, otherNames);
    const cleanServer = patch.server.trim() || original.server;
    const cleanPort = patch.port > 0 ? patch.port : original.port;
    const cleanDialer =
      patch.dialerProxy?.trim() && patch.dialerProxy.trim() !== finalName
        ? patch.dialerProxy.trim()
        : null;

    let updatedNode: ProxyNode;
    try {
      updatedNode = await onPatchNodeRawYaml(
        original,
        finalName,
        cleanServer,
        cleanPort,
        patch.udp,
        cleanDialer,
      );
    } catch (err) {
      onNotify(formatError(err), true);
      return false;
    }

    const renamed = finalName !== original.name;
    let nextProxies: ProxyNode[];
    try {
      nextProxies = await Promise.all(
        active.proxies.map((n) => {
          if (n.id === original.id) return Promise.resolve(updatedNode);
          if (renamed && n.dialerProxy === original.name) {
            return patchNodeSafely(n, { dialerProxy: finalName });
          }
          return Promise.resolve(n);
        }),
      );
    } catch (err) {
      onNotify(formatError(err), true);
      return false;
    }

    const nextGroups = applyGroupMemberships(
      active.proxyGroups,
      original.name,
      finalName,
      patch.selectedGroups,
    );

    const ok = await onSaveProfile({
      ...active,
      proxies: nextProxies,
      proxyGroups: nextGroups,
    });
    if (ok) onNotify('已保存节点');
    return ok;
  };

  const handleSaveEditedNodeYaml = async (
    original: ProxyNode,
    rawYaml: string,
    selectedGroups: Set<string>,
  ): Promise<boolean> => {
    if (!active) return false;
    let parsed: ProxyNode[];
    try {
      parsed = await onParseRawYaml(rawYaml);
    } catch (err) {
      onNotify(formatError(err), true);
      return false;
    }
    if (parsed.length === 0) {
      onNotify('YAML 格式无效', true);
      return false;
    }
    const first = parsed[0];
    const otherNames = new Set(
      active.proxies.filter((n) => n.id !== original.id).map((n) => n.name),
    );
    const finalName = ensureUniqueName(first.name.trim() || original.name, otherNames);
    const preservedOriginalDomain =
      isIpLiteral(first.server) && original.originalDomain?.trim()
        ? original.originalDomain.trim()
        : null;
    let updatedNode: ProxyNode = {
      ...first,
      id: original.id,
      name: finalName,
      source: original.source,
      subscriptionId: original.subscriptionId,
      originProfileId: original.originProfileId,
      originProfileName: original.originProfileName,
      originalDomain: preservedOriginalDomain,
    };

    if (finalName !== first.name) {
      try {
        updatedNode = await patchNodeSafely(updatedNode, { name: finalName });
      } catch (err) {
        onNotify(formatError(err), true);
        return false;
      }
    }

    const renamed = finalName !== original.name;
    let nextProxies: ProxyNode[];
    try {
      nextProxies = await Promise.all(
        active.proxies.map((n) => {
          if (n.id === original.id) return Promise.resolve(updatedNode);
          if (renamed && n.dialerProxy === original.name) {
            return patchNodeSafely(n, { dialerProxy: finalName });
          }
          return Promise.resolve(n);
        }),
      );
    } catch (err) {
      onNotify(formatError(err), true);
      return false;
    }

    const nextGroups = applyGroupMemberships(
      active.proxyGroups,
      original.name,
      finalName,
      selectedGroups,
    );

    const ok = await onSaveProfile({
      ...active,
      proxies: nextProxies,
      proxyGroups: nextGroups,
    });
    if (ok) onNotify('已保存节点');
    return ok;
  };

  const handleCleanFailedNodes = async () => {
    if (!active || failedFilteredNodes.length === 0) return;
    const count = failedFilteredNodes.length;
    const ok = await deleteNodesByIds(
      new Set(failedFilteredNodes.map((n) => n.id)),
      `已移除 ${count} 个超时节点`,
    );
    if (ok) {
      setSelectedNodeIds((prev) => {
        const next = new Set(prev);
        failedFilteredNodes.forEach((n) => next.delete(n.id));
        return next;
      });
    }
  };

  const canReorderInList =
    searchQuery.trim() === '' &&
    effectiveFilter === '全部' &&
    nodeSort === 'default';

  return (
    <div className="space-y-4">
      {/* Top 4 Sub-tabs Segmented Bar */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-1 grid grid-cols-4 gap-1">
        {[
          { idx: 0 as NodeSubTab, label: `当前节点 (${proxies.length})` },
          { idx: 1 as NodeSubTab, label: `节点池 (${pool.length})` },
          { idx: 2 as NodeSubTab, label: `节点订阅 (${nodeSubscriptions.length})` },
          { idx: 3 as NodeSubTab, label: `中转绑定 (${relayedNodes.length})` },
        ].map((item) => {
          const isSelected = subTab === item.idx;
          return (
            <button
              key={item.idx}
              type="button"
              onClick={() => setSubTab(item.idx)}
              className={`h-9 px-3 rounded-lg text-[13px] transition-colors truncate ${
                isSelected
                  ? 'bg-[#007AFF]/12 text-[#0062CC] font-semibold'
                  : 'text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] font-medium'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {/* ================= SUB-TAB 0: 当前节点 ================= */}
      {subTab === 0 && (
        <div className="space-y-3">
          {/* White Filter & Actions Card */}
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 text-[#334B68] absolute left-3.5 inset-y-0 my-auto pointer-events-none" />
              <input
                ref={nodeSearchRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索节点名称或服务器地址..."
                className="w-full h-9 pl-9 pr-8 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68] focus:outline-none focus:border-[#007AFF] focus:bg-white transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 inset-y-0 my-auto h-6 w-6 flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Filter Chips */}
            <div className="flex flex-wrap gap-1.5">
              {filterChips.map((tag) => {
                const sel = effectiveFilter === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setSelectedFilter(tag)}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                      sel
                        ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                        : 'bg-[#F8FAFC] text-[#334B68] border-[#E2E8F0] hover:text-[#0B192E] hover:border-slate-300'
                    }`}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>

            {/* Action Row */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <SpeedtestModePill
                  mode={speedtestMode}
                  onChange={onChangeSpeedtestMode}
                />

                {testingLatency ? (
                  <button
                    type="button"
                    onClick={() => void onCancelSpeedtest()}
                    className="h-8 px-3 rounded-lg border border-[#DC2626]/40 bg-[#FEE2E2]/60 hover:bg-[#FEE2E2] text-[12px] font-semibold text-[#DC2626] font-mono tabular-nums inline-flex items-center gap-1.5 transition-colors"
                  >
                    <Square className="w-3 h-3 fill-current shrink-0" />
                    <span>
                      停止{' '}
                      {latencyProgress
                        ? `${latencyProgress.done}/${latencyProgress.total}`
                        : ''}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={filteredNodes.length === 0}
                    onClick={() =>
                      void onTestNodes(
                        selectedNodes.length > 0 ? selectedNodes : filteredNodes,
                      )
                    }
                    className="h-8 px-3 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#0B192E] inline-flex items-center gap-1.5 disabled:opacity-45 disabled:pointer-events-none transition-colors"
                  >
                    <Gauge className="w-3.5 h-3.5 text-[#0062CC]" />
                    <span>
                      {selectedNodes.length > 0
                        ? `测速已选 (${selectedNodes.length})`
                        : '一键测速'}
                    </span>
                  </button>
                )}

                <SpeedtestSettingsPopover
                  mode={speedtestMode}
                  settings={speedtestSettings}
                  onChange={onChangeSpeedtestSettings}
                />

                <button
                  type="button"
                  onClick={() => setNodeSort((prev) => nextSortMode(prev))}
                  className={`h-8 px-2.5 rounded-lg border text-[12px] font-medium tabular-nums inline-flex items-center gap-1.5 transition-colors ${
                    nodeSort !== 'default'
                      ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                      : 'bg-white text-[#0B192E] border-[#E2E8F0] hover:bg-[#F8FAFC]'
                  }`}
                >
                  <ArrowUpDown className="w-3.5 h-3.5" />
                  <span>{sortModeLabel(nodeSort)}</span>
                </button>

                {filteredNodes.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedNodeIds((prev) => {
                        const allSelected = filteredNodes.every((n) => prev.has(n.id));
                        const next = new Set(prev);
                        if (allSelected) {
                          filteredNodes.forEach((n) => next.delete(n.id));
                        } else {
                          filteredNodes.forEach((n) => next.add(n.id));
                        }
                        return next;
                      })
                    }
                    className="h-8 px-2.5 rounded-lg text-[12px] font-medium text-[#0062CC] hover:bg-[#007AFF]/12/50 transition-colors"
                  >
                    {filteredNodes.every((n) => selectedNodeIds.has(n.id))
                      ? '取消全选'
                      : '全选筛选'}
                  </button>
                )}

                {!testingLatency && failedFilteredNodes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowCleanFailedConfirm(true)}
                    className="h-8 px-2.5 rounded-lg text-[12px] font-medium text-[#DC2626] hover:bg-[#FEE2E2]/50 tabular-nums inline-flex items-center gap-1 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>清理超时 ({failedFilteredNodes.length})</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={domainNodes.length === 0}
                  onClick={() => setShowDomainConfirm(true)}
                  className="h-8 px-3 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#0B192E] tabular-nums inline-flex items-center gap-1.5 disabled:opacity-45 disabled:pointer-events-none transition-colors"
                >
                  <Globe className="w-3.5 h-3.5 text-[#059669]" />
                  <span>域名转IP ({domainNodes.length})</span>
                </button>

                {restorableNodes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowRestoreDomainConfirm(true)}
                    className="h-8 px-3 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#0B192E] inline-flex items-center gap-1.5 transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-[#0062CC]" />
                    <span>恢复域名 ({restorableNodes.length})</span>
                  </button>
                )}

                {otherFullProfiles.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowImportFromProfile(true)}
                    className="h-8 px-3 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#0B192E] inline-flex items-center gap-1.5 transition-colors"
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5 text-[#0062CC]" />
                    <span>跨配置引入</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setShowAddNodeModal(true)}
                className="h-8 px-3.5 rounded-lg bg-[#007AFF] hover:bg-[#0062CC] text-white text-[12px] font-medium inline-flex items-center gap-1 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>添加节点</span>
              </button>
            </div>
          </div>

          {/* Node Cards List */}
          {proxies.length === 0 ? (
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 flex flex-col items-start gap-3">
              <div className="text-[15px] font-semibold text-[#0B192E]">
                暂无节点
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddNodeModal(true)}
                  className="h-9 px-4 rounded-xl bg-[#007AFF] hover:bg-[#0062CC] text-white text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span>添加节点</span>
                </button>
                {pool.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSubTab(1)}
                    className="h-9 px-4 rounded-xl border border-[#059669] text-[#059669] hover:bg-[#ECFDF5] text-[13px] font-medium transition-colors"
                  >
                    从节点池挑 ({pool.length})
                  </button>
                )}
              </div>
            </div>
          ) : filteredNodes.length === 0 ? (
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 text-center text-[13px] text-[#334B68]">
              无匹配节点
            </div>
          ) : (
            <div className={`space-y-2 ${selectedNodeIds.size > 0 ? 'pb-16' : ''}`}>
              {filteredNodes.slice(0, visibleLimit).map((node, idx) => {
                const subName = node.subscriptionId
                  ? subNameById.get(node.subscriptionId)
                  : undefined;
                const lat = latencies[node.id];
                const isDomain = !isIpLiteral(node.server);
                const isSelected = selectedNodeIds.has(node.id);
                const relayStatus = getRelayStatus(node.dialerProxy, node.name);

                return (
                  <div
                    key={node.id}
                    onClick={() => setEditingNode(node)}
                    className={`rounded-xl px-4 py-3 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-[#007AFF]/12/20 border-[1.5px] border-[#007AFF]'
                        : 'bg-white border border-[#E2E8F0] hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleRangeSelect(
                            filteredNodes,
                            node.id,
                            e.shiftKey,
                            lastClickedNodeIdRef,
                            setSelectedNodeIds,
                          );
                        }}
                        aria-label="选择节点"
                        className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                          isSelected
                            ? 'bg-[#007AFF] border-[#007AFF] text-white'
                            : 'bg-white border-slate-300 hover:border-[#007AFF]'
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3 stroke-[2.5]" />}
                      </button>

                      <div className="min-w-0 flex-1 space-y-1.5">
                        {/* Line 1: Name + Protocol + Source */}
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[14px] font-semibold text-[#0B192E] truncate max-w-[360px]">
                            {node.name}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-[#007AFF]/12 text-[#0062CC] font-mono text-[12px] font-semibold shrink-0">
                            {node.type.toUpperCase()}
                          </span>
                          {node.source === 'CUSTOM' ? (
                            <span className="px-2 py-0.5 rounded bg-[#ECFDF5] text-[#059669] font-mono text-[12px] font-semibold shrink-0">
                              自定义
                            </span>
                          ) : subName ? (
                            <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] font-mono text-[12px] font-semibold shrink-0">
                              {subName}
                            </span>
                          ) : node.originProfileName ? (
                            <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] font-mono text-[12px] font-semibold shrink-0">
                              池:{node.originProfileName}
                            </span>
                          ) : null}
                        </div>

                        {/* Line 2: server:port + Speedtest Chips + 转IP + 中转 */}
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-[12px] text-[#334B68] truncate max-w-[320px]">
                            {formatHostPort(node.server, node.port)}
                          </span>

                          <LatencyChip
                            latency={lat}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onTestNodes([node]);
                            }}
                          />

                          <SpeedChip
                            latency={lat}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onTestNodes([node], 'full');
                            }}
                          />

                          <EgressIpChip
                            egressIp={lat?.egressIp}
                            onCopy={copyEgressIp}
                          />

                          {isDomain ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void onConvertDomainToIp([node.id]);
                              }}
                              className="px-2 py-0.5 rounded bg-[#ECFDF5] hover:bg-emerald-100 text-[#059669] font-mono text-[12px] font-semibold transition-colors"
                            >
                              转IP
                            </button>
                          ) : node.originalDomain?.trim() ? (
                            <button
                              type="button"
                              title={`原域名: ${node.originalDomain.trim()}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void onRestoreDomain([node.id]);
                              }}
                              className="px-2 py-0.5 rounded bg-[#007AFF]/12 hover:bg-sky-200/70 text-[#0062CC] font-mono text-[12px] font-semibold transition-colors"
                            >
                              恢复域名
                            </button>
                          ) : null}

                          {node.dialerProxy && (
                            <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] font-mono text-[12px] font-semibold">
                              中转: {node.dialerProxy}
                            </span>
                          )}

                          {relayStatus === 'disabled' && (
                            <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] text-[12px] font-semibold">
                              目标已停用
                            </span>
                          )}
                          {relayStatus === 'missing' && (
                            <span className="px-2 py-0.5 rounded bg-[#FEE2E2] text-[#DC2626] text-[12px] font-semibold">
                              目标缺失
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Right Actions */}
                    <div
                      className="flex items-center gap-0.5 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {canReorderInList && (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => void handleMoveNode(node.id, 'top')}
                            title="置顶"
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                          >
                            <ArrowUpToLine className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => void handleMoveNode(node.id, 'up')}
                            title="上移"
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                          >
                            <ArrowUp className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === filteredNodes.length - 1}
                            onClick={() => void handleMoveNode(node.id, 'down')}
                            title="下移"
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                          >
                            <ArrowDown className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === filteredNodes.length - 1}
                            onClick={() => void handleMoveNode(node.id, 'bottom')}
                            title="置底"
                            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                          >
                            <ArrowDownToLine className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}

                      {otherProfiles.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setTransferringNodes([node])}
                          title="跨配置复制/移动"
                          className="w-7 h-7 rounded-lg flex items-center justify-center text-[#0062CC] hover:bg-[#007AFF]/12/60 transition-colors"
                        >
                          <FolderInput className="w-4 h-4" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleDeleteNode(node.id)}
                        title="删除节点"
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-[#DC2626] hover:bg-[#FEE2E2]/60 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}

              {filteredNodes.length > visibleLimit && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((v) => v + PAGE_STEP)}
                    className="flex-1 py-2.5 rounded-xl bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[13px] font-medium text-[#0062CC] transition-colors"
                  >
                    加载更多（已显示 {visibleLimit} / {filteredNodes.length}）
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibleLimit(filteredNodes.length)}
                    className="px-4 py-2.5 rounded-xl bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[13px] font-medium text-[#334B68] hover:text-[#0B192E] transition-colors"
                  >
                    显示全部
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Floating Bottom Batch Action Bar */}
          {selectedNodes.length > 0 && (
            <div className="sticky bottom-3 z-20 bg-white border-[1.5px] border-[#007AFF] shadow-lg rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <span className="text-[13px] font-semibold text-[#0B192E] tabular-nums">
                  已选 {selectedNodes.length} 个
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedNodeIds(new Set())}
                  className="text-[12px] text-[#334B68] hover:text-[#0B192E]"
                >
                  清空
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void copyNodeUris(selectedNodes)}
                  className="h-8 px-2.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#0B192E] text-[12px] font-medium transition-colors"
                >
                  导出链接
                </button>

                {groupNames.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowBatchGroupModal(true)}
                    className="h-8 px-2.5 rounded-lg bg-[#ECFDF5] hover:bg-emerald-100 text-[#059669] text-[12px] font-medium transition-colors"
                  >
                    入策略组
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowBatchRenameModal(true)}
                  className="h-8 px-2.5 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#0B192E] text-[12px] font-medium transition-colors"
                >
                  批量改名
                </button>

                {selectedDomainIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void onConvertDomainToIp(selectedDomainIds)}
                    className="h-8 px-2.5 rounded-lg bg-[#ECFDF5] hover:bg-emerald-100 text-[#059669] text-[12px] font-medium transition-colors"
                  >
                    转IP ({selectedDomainIds.length})
                  </button>
                )}

                {selectedRestorableIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void onRestoreDomain(selectedRestorableIds)}
                    className="h-8 px-2.5 rounded-lg bg-[#007AFF]/12 hover:bg-sky-200/70 text-[#0062CC] text-[12px] font-medium transition-colors"
                  >
                    恢复域名 ({selectedRestorableIds.length})
                  </button>
                )}

                {otherProfiles.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setTransferringNodes(selectedNodes)}
                    className="h-8 px-2.5 rounded-lg bg-[#007AFF]/12 hover:bg-sky-200/70 text-[#0062CC] text-[12px] font-medium transition-colors"
                  >
                    转配置
                  </button>
                )}

                <button
                  type="button"
                  onClick={() =>
                    setBindRelayInitialExits(selectedNodes.map((n) => n.id))
                  }
                  className="h-8 px-2.5 rounded-lg bg-[#FEF3C7] hover:bg-amber-200/70 text-[#D97706] text-[12px] font-medium transition-colors"
                >
                  绑中转
                </button>

                <button
                  type="button"
                  onClick={() => void handleBatchDeleteNodes()}
                  className="h-8 px-2.5 rounded-lg bg-[#FEE2E2] hover:bg-rose-200 text-[#DC2626] text-[12px] font-medium transition-colors"
                >
                  删除
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================= SUB-TAB 1: 节点池 ================= */}
      {subTab === 1 && (
        <div className="space-y-3 relative">
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-2.5">
            <div className="relative">
              <Search className="w-4 h-4 text-[#334B68] absolute left-3.5 inset-y-0 my-auto pointer-events-none" />
              <input
                ref={poolSearchRef}
                type="text"
                value={poolSearch}
                onChange={(e) => {
                  setPoolSearch(e.target.value);
                  setPoolVisibleLimit(PAGE_STEP);
                }}
                placeholder="搜索节点池（名称 / 地址 / 来源配置）..."
                className="w-full h-9 pl-9 pr-8 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68] focus:outline-none focus:border-[#007AFF] focus:bg-white transition-colors"
              />
              {poolSearch && (
                <button
                  type="button"
                  onClick={() => setPoolSearch('')}
                  className="absolute right-2 inset-y-0 my-auto h-6 w-6 flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Source Filter Chips */}
            <div className="flex flex-wrap gap-1.5">
              {poolSources.map((src) => {
                const sel = effectivePoolSource === src;
                return (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setPoolSourceFilter(src)}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                      sel
                        ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                        : 'bg-[#F8FAFC] text-[#334B68] border-[#E2E8F0] hover:text-[#0B192E]'
                    }`}
                  >
                    {src}
                  </button>
                );
              })}
            </div>

            {/* Protocol Filter Chips */}
            <div className="flex flex-wrap gap-1.5">
              {poolProtocols.map((proto) => {
                const sel = effectivePoolProto === proto;
                return (
                  <button
                    key={proto}
                    type="button"
                    onClick={() => setPoolProtoFilter(proto)}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                      sel
                        ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                        : 'bg-[#F8FAFC] text-[#334B68] border-[#E2E8F0] hover:text-[#0B192E]'
                    }`}
                  >
                    {proto}
                  </button>
                );
              })}
            </div>

            {/* Pool Action Row */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <SpeedtestModePill
                mode={speedtestMode}
                onChange={onChangeSpeedtestMode}
              />

              {testingPool ? (
                <button
                  type="button"
                  onClick={() => void onCancelSpeedtest()}
                  className="h-8 px-3 rounded-lg border border-[#DC2626]/40 bg-[#FEE2E2]/60 hover:bg-[#FEE2E2] text-[12px] font-semibold text-[#DC2626] font-mono tabular-nums inline-flex items-center gap-1.5 transition-colors"
                >
                  <Square className="w-3 h-3 fill-current shrink-0" />
                  <span>
                    停止{' '}
                    {poolProgress
                      ? `${poolProgress.done}/${poolProgress.total}`
                      : ''}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={
                    selectedPoolEntries.length === 0 && filteredPool.length === 0
                  }
                  onClick={() =>
                    void onTestPoolNodes(
                      selectedPoolEntries.length > 0
                        ? selectedPoolEntries
                        : filteredPool,
                    )
                  }
                  className="h-8 px-3 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#0B192E] tabular-nums inline-flex items-center gap-1.5 disabled:opacity-45 disabled:pointer-events-none transition-colors"
                >
                  <Gauge className="w-3.5 h-3.5 text-[#0062CC]" />
                  <span>
                    {selectedPoolEntries.length > 0
                      ? `测速已选 (${selectedPoolEntries.length})`
                      : '一键测速'}
                  </span>
                </button>
              )}

              <SpeedtestSettingsPopover
                mode={speedtestMode}
                settings={speedtestSettings}
                onChange={onChangeSpeedtestSettings}
              />

              <button
                type="button"
                onClick={() => setPoolSort((prev) => nextSortMode(prev))}
                className={`h-8 px-2.5 rounded-lg border text-[12px] font-medium tabular-nums inline-flex items-center gap-1.5 transition-colors ${
                  poolSort !== 'default'
                    ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                    : 'bg-white text-[#0B192E] border-[#E2E8F0] hover:bg-[#F8FAFC]'
                }`}
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
                <span>{sortModeLabel(poolSort)}</span>
              </button>

              <button
                type="button"
                disabled={filteredPool.length === 0}
                onClick={() =>
                  setSelectedPoolKeys((prev) => {
                    const next = new Set(prev);
                    filteredPool.forEach((e) => next.add(e.key));
                    return next;
                  })
                }
                className="h-8 px-2.5 rounded-lg text-[12px] font-medium text-[#0062CC] hover:bg-[#007AFF]/12/50 disabled:opacity-45 transition-colors"
              >
                全选筛选
              </button>

              {connectedPoolEntries.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedPoolKeys((prev) => {
                      const next = new Set(prev);
                      connectedPoolEntries.forEach((e) => next.add(e.key));
                      return next;
                    })
                  }
                  className="h-8 px-2.5 rounded-lg text-[12px] font-medium text-[#059669] hover:bg-[#ECFDF5] tabular-nums transition-colors"
                >
                  全选连通
                </button>
              )}

              {selectedPoolKeys.size > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedPoolKeys(new Set())}
                  className="h-8 px-2.5 rounded-lg text-[12px] font-medium text-[#DC2626] hover:bg-[#FEE2E2]/50 tabular-nums transition-colors"
                >
                  清空 ({selectedPoolKeys.size})
                </button>
              )}
            </div>
          </div>

          {filteredPool.length === 0 ? (
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 text-center text-[13px] text-[#334B68]">
              暂无节点池条目
            </div>
          ) : (
            <div className="space-y-2 pb-16">
              {filteredPool.slice(0, poolVisibleLimit).map((entry: GlobalPoolNode) => {
                const isSelected = selectedPoolKeys.has(entry.key);
                const lat =
                  poolLatencies[entry.key] ?? poolLatencies[entry.node.id];
                const endpointKey = `${entry.node.type.toLowerCase()}|${entry.node.server.toLowerCase()}|${entry.node.port}`;
                const alreadyInActive =
                  proxyNameSet.has(entry.node.name) ||
                  existingEndpointKeys.has(endpointKey);

                return (
                  <div
                    key={entry.key}
                    onClick={() =>
                      setSelectedPoolKeys((prev) => {
                        const next = new Set(prev);
                        if (next.has(entry.key)) next.delete(entry.key);
                        else next.add(entry.key);
                        return next;
                      })
                    }
                    className={`rounded-xl px-4 py-3 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-[#ECFDF5]/70 border-[1.5px] border-[#059669]'
                        : 'bg-white border border-[#E2E8F0] hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <span
                        className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                          isSelected
                            ? 'bg-[#059669] border-[#059669] text-white'
                            : 'bg-white border-slate-300'
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3 stroke-[2.5]" />}
                      </span>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`text-[14px] font-semibold truncate max-w-[360px] ${
                              isSelected ? 'text-[#059669]' : 'text-[#0B192E]'
                            }`}
                          >
                            {entry.node.name}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-[#007AFF]/12 text-[#0062CC] font-mono text-[12px] font-semibold shrink-0">
                            {entry.node.type.toUpperCase()}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] font-mono text-[12px] font-semibold shrink-0">
                            来自:{entry.originProfileName}
                          </span>
                          {alreadyInActive && (
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-[#334B68] text-[12px] font-medium shrink-0">
                              已在当前配置
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-[12px] text-[#334B68] truncate max-w-[340px]">
                            {formatHostPort(entry.node.server, entry.node.port)}
                          </span>
                          <LatencyChip
                            latency={lat}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onTestPoolNodes([entry]);
                            }}
                          />
                          <SpeedChip
                            latency={lat}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onTestPoolNodes([entry], 'full');
                            }}
                          />
                          <EgressIpChip
                            egressIp={lat?.egressIp}
                            onCopy={copyEgressIp}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

              {filteredPool.length > poolVisibleLimit && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPoolVisibleLimit((v) => v + PAGE_STEP)}
                    className="flex-1 py-2.5 rounded-xl bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[13px] font-medium text-[#0062CC] transition-colors"
                  >
                    加载更多（已显示 {poolVisibleLimit} / {filteredPool.length}）
                  </button>
                  <button
                    type="button"
                    onClick={() => setPoolVisibleLimit(filteredPool.length)}
                    className="px-4 py-2.5 rounded-xl bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[13px] font-medium text-[#334B68] hover:text-[#0B192E] transition-colors"
                  >
                    显示全部
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Floating Bottom Bar when selected */}
          {selectedPoolKeys.size > 0 && (
            <div className="sticky bottom-3 z-20 bg-white border-[1.5px] border-[#059669] shadow-lg rounded-xl px-4 py-3 flex items-center justify-between gap-3">
              <span className="text-[13px] font-semibold text-[#0B192E]">
                已选 {selectedPoolKeys.size} 个节点
              </span>
              <button
                type="button"
                onClick={() => {
                  if (groupNames.length === 0) {
                    const keys = Array.from(selectedPoolKeys);
                    setSelectedPoolKeys(new Set());
                    void onAddFromPool(keys, activeId, []);
                  } else {
                    setShowPoolTargetGroups(true);
                  }
                }}
                className="h-9 px-4 rounded-xl bg-[#059669] hover:bg-[#047857] text-white text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>加入当前配置</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* ================= SUB-TAB 2: 节点订阅 ================= */}
      {subTab === 2 && (
        <div className="space-y-3">
          {/* Header Bar */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[#334B68]">
              共 {nodeSubscriptions.length} 个节点订阅
            </span>
            <div className="flex items-center gap-2">
              {nodeSubscriptions.length > 0 && (
                <button
                  type="button"
                  disabled={subBusy}
                  onClick={async () => {
                    setSubBusy(true);
                    try {
                      await onRefreshAllSubs();
                    } finally {
                      setSubBusy(false);
                    }
                  }}
                  className="h-8 px-3 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#0B192E] inline-flex items-center gap-1.5 disabled:opacity-45 transition-colors"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-[#0062CC] ${
                      subBusy && !refreshingSubId ? 'animate-spin' : ''
                    }`}
                  />
                  <span>更新全部</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setEditingSub(null);
                  setShowSubModal(true);
                }}
                className="h-8 px-3.5 rounded-lg bg-[#007AFF] hover:bg-[#0062CC] text-white text-[12px] font-medium inline-flex items-center gap-1 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>添加订阅</span>
              </button>
            </div>
          </div>

          {nodeSubscriptions.length === 0 ? (
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 text-center text-[13px] text-[#334B68]">
              暂无节点订阅
            </div>
          ) : (
            <div className="space-y-2.5">
              {nodeSubscriptions.map((sub) => {
                const quota = formatSubscriptionUserinfo(sub.userinfo);
                const isThisRefreshing = refreshingSubId === sub.id;

                return (
                  <div
                    key={sub.id}
                    className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[14px] font-semibold text-[#0B192E] truncate">
                            {sub.name}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-[#007AFF]/12 text-[#0062CC] font-mono text-[12px] font-semibold">
                            {sub.nodeCount} 节点
                          </span>
                          {sub.namePrefix.trim() && (
                            <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] font-mono text-[12px] font-semibold">
                              前缀:{sub.namePrefix.trim()}
                            </span>
                          )}
                          {quota && (
                            <span
                              className={`px-2 py-0.5 rounded font-mono text-[12px] font-semibold ${
                                quota.expired
                                  ? 'bg-[#FEE2E2] text-[#DC2626]'
                                  : 'bg-[#F8FAFC] border border-[#E2E8F0] text-[#334B68]'
                              }`}
                            >
                              {quota.text}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[12px] text-[#334B68] truncate">
                          {sub.url}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={subBusy}
                          onClick={async () => {
                            setSubBusy(true);
                            setRefreshingSubId(sub.id);
                            try {
                              await onRefreshSub(sub.id);
                            } finally {
                              setRefreshingSubId(null);
                              setSubBusy(false);
                            }
                          }}
                          title="更新订阅"
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-[#0062CC] hover:bg-[#007AFF]/12/60 disabled:opacity-45 transition-colors"
                        >
                          <RefreshCw
                            className={`w-4 h-4 ${isThisRefreshing ? 'animate-spin' : ''}`}
                          />
                        </button>
                        <button
                          type="button"
                          disabled={subBusy}
                          onClick={() => {
                            setEditingSub(sub);
                            setShowSubModal(true);
                          }}
                          title="编辑订阅"
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-45 transition-colors"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          disabled={subBusy}
                          onClick={() => setDeletingSub(sub)}
                          title="删除订阅"
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-[#DC2626] hover:bg-[#FEE2E2]/60 disabled:opacity-45 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3 pt-0.5">
                      <span
                        className={`text-[12px] truncate ${
                          sub.autoAddToGroups.length > 0
                            ? 'text-[#059669] font-medium'
                            : 'text-[#334B68]'
                        }`}
                      >
                        {sub.autoAddToGroups.length > 0
                          ? `自动加入: ${sub.autoAddToGroups.join('、')}`
                          : '仅导入节点'}
                      </span>
                      <span className="font-mono text-[12px] text-[#334B68] shrink-0">
                        {formatTimestamp(sub.lastUpdatedAt)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================= SUB-TAB 3: 中转绑定 ================= */}
      {subTab === 3 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <span className="text-[13px] font-medium text-[#334B68]">
                共 {relayedNodes.length} 条中转绑定
              </span>
              {relayedNodes.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedRelayIds(
                      selectedRelayIds.size === relayedNodes.length
                        ? new Set()
                        : new Set(relayedNodes.map((n) => n.id)),
                    )
                  }
                  className="text-[12px] font-medium text-[#0062CC] hover:underline"
                >
                  {selectedRelayIds.size === relayedNodes.length
                    ? '取消全选'
                    : '全选'}
                </button>
              )}
            </div>
            <button
              type="button"
              disabled={proxies.length === 0}
              onClick={() => setBindRelayInitialExits([])}
              className="h-8 px-3.5 rounded-lg bg-[#007AFF] hover:bg-[#0062CC] text-white text-[12px] font-medium inline-flex items-center gap-1.5 disabled:opacity-45 disabled:pointer-events-none transition-colors"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>绑定中转</span>
            </button>
          </div>

          {relayedNodes.length === 0 ? (
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 text-center text-[13px] text-[#334B68]">
              暂无中转绑定
            </div>
          ) : (
            <div className={`space-y-2.5 ${selectedRelayIds.size > 0 ? 'pb-16' : ''}`}>
              {relayedNodes.map((node) => {
                const isSelected = selectedRelayIds.has(node.id);
                const relayStatus = getRelayStatus(node.dialerProxy, node.name);
                const borderCls = isSelected
                  ? 'border-[1.5px] border-[#007AFF] bg-[#007AFF]/12/15'
                  : relayStatus === 'missing'
                    ? 'border-[1.5px] border-[#DC2626]/60 bg-white'
                    : relayStatus === 'disabled'
                      ? 'border-[1.5px] border-[#D97706]/60 bg-white'
                      : 'border-[1.5px] border-[#059669] bg-white';

                return (
                  <div
                    key={node.id}
                    onClick={() => setEditingNode(node)}
                    className={`${borderCls} rounded-xl px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer hover:shadow-sm transition-all`}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleRangeSelect(
                            relayedNodes,
                            node.id,
                            e.shiftKey,
                            lastClickedRelayIdRef,
                            setSelectedRelayIds,
                          );
                        }}
                        aria-label="选择中转项"
                        className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                          isSelected
                            ? 'bg-[#007AFF] border-[#007AFF] text-white'
                            : 'bg-white border-slate-300 hover:border-[#007AFF]'
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3 stroke-[2.5]" />}
                      </button>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-[13px] font-semibold text-[#0B192E] truncate">
                            入口 [{node.dialerProxy}] → 出口 [{node.name}]
                          </span>
                          {relayStatus === 'disabled' && (
                            <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] text-[12px] font-semibold shrink-0">
                              目标已停用
                            </span>
                          )}
                          {relayStatus === 'missing' && (
                            <span className="px-2 py-0.5 rounded bg-[#FEE2E2] text-[#DC2626] text-[12px] font-semibold shrink-0">
                              目标缺失
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[12px] text-[#334B68] truncate">
                          中转: {node.dialerProxy} ·{' '}
                          {formatHostPort(node.server, node.port)}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleUnbindRelay(node.id);
                      }}
                      title="解绑中转"
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-[#DC2626] hover:bg-[#FEE2E2]/60 shrink-0 transition-colors"
                    >
                      <Unlink className="w-4 h-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Floating Bottom Batch Bar for Relays */}
          {selectedRelayIds.size > 0 && (
            <div className="sticky bottom-3 z-20 bg-white border-[1.5px] border-[#007AFF] shadow-lg rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <span className="text-[13px] font-semibold text-[#0B192E] tabular-nums">
                  已选 {selectedRelayIds.size} 项
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedRelayIds(new Set())}
                  className="text-[12px] text-[#334B68] hover:text-[#0B192E]"
                >
                  清空
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowBatchRebindModal(true)}
                  className="h-8 px-3 rounded-lg bg-[#007AFF]/12 hover:bg-sky-200/70 text-[#0062CC] text-[12px] font-medium transition-colors"
                >
                  批量换绑入口
                </button>
                <button
                  type="button"
                  onClick={() => void handleBatchUnbindRelays()}
                  className="h-8 px-3 rounded-lg bg-[#FEE2E2] hover:bg-rose-200 text-[#DC2626] text-[12px] font-medium transition-colors"
                >
                  批量解绑
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================= MODALS ================= */}

      {/* Add Node Modal (3 tabs: 订阅导入 | URI 链接 | YAML) */}
      {showAddNodeModal && (
        <AddNodeModal
          groupNames={groupNames}
          onClose={() => setShowAddNodeModal(false)}
          onAddSubscription={(name, url, prefix, groups) =>
            onUpsertSub(
              {
                id: '',
                name,
                url,
                namePrefix: prefix,
                autoAddToGroups: groups,
                lastUpdatedAt: 0,
                nodeCount: 0,
                userinfo: '',
              },
              true,
            )
          }
          onAddRaw={handleAddParsedNodes}
        />
      )}

      {/* Edit Node Modal (2 tabs: 基础设置 | 原始 YAML) */}
      {editingNode && (
        <EditNodeModal
          node={editingNode}
          entryCandidates={entryCandidates}
          groupNames={groupNames}
          initialMemberGroups={proxyGroups
            .filter((g) => g.proxies.includes(editingNode.name))
            .map((g) => g.name)}
          latency={latencies[editingNode.id]}
          onTestLatency={() => void onTestNodes([editingNode])}
          onTestSpeed={() => void onTestNodes([editingNode], 'full')}
          onCopyEgressIp={copyEgressIp}
          onCopyUri={() => void copyNodeUris([editingNode])}
          onResolveDomain={onResolveDomain}
          onConvertToIp={async (chosenIp) => {
            const ok = await onConvertDomainToIp([editingNode.id], chosenIp);
            if (ok) setEditingNode(null);
          }}
          onRestoreToDomain={async () => {
            const ok = await onRestoreDomain([editingNode.id]);
            if (ok) setEditingNode(null);
          }}
          onClose={() => setEditingNode(null)}
          onSaveBasic={async (patch) => {
            const ok = await handleSaveEditedNodeBasic(editingNode, patch);
            if (ok) setEditingNode(null);
            return ok;
          }}
          onSaveYaml={async (raw, selectedGroups) => {
            const ok = await handleSaveEditedNodeYaml(
              editingNode,
              raw,
              selectedGroups,
            );
            if (ok) setEditingNode(null);
            return ok;
          }}
        />
      )}

      {/* Batch Assign/Remove Groups Modal */}
      {showBatchGroupModal && selectedNodeIds.size > 0 && (
        <BatchGroupModal
          selectedCount={selectedNodeIds.size}
          groupNames={groupNames}
          onClose={() => setShowBatchGroupModal(false)}
          onConfirm={async (chosenGroups, addMode) => {
            const ok = await handleBatchAssignGroups(chosenGroups, addMode);
            if (ok) setShowBatchGroupModal(false);
            return ok;
          }}
        />
      )}

      {/* Batch Rename Modal */}
      {showBatchRenameModal && selectedNodes.length > 0 && (
        <BatchRenameModal
          selectedNodes={selectedNodes}
          onClose={() => setShowBatchRenameModal(false)}
          onConfirm={async (prefix, findText, replaceText) => {
            const ok = await handleBatchRenameNodes(
              prefix,
              findText,
              replaceText,
            );
            if (ok) setShowBatchRenameModal(false);
            return ok;
          }}
        />
      )}

      {/* Batch Rebind Relay Modal (from 中转绑定) */}
      {showBatchRebindModal && selectedRelayIds.size > 0 && (
        <BatchRebindRelayModal
          count={selectedRelayIds.size}
          entryCandidates={entryCandidates.filter(
            (c) =>
              !proxies.some(
                (n) => selectedRelayIds.has(n.id) && n.name === c,
              ),
          )}
          onClose={() => setShowBatchRebindModal(false)}
          onConfirm={async (entry) => {
            const ok = await handleBindRelay(
              entry,
              Array.from(selectedRelayIds),
              '已换绑',
            );
            if (ok) {
              setShowBatchRebindModal(false);
              setSelectedRelayIds(new Set());
            }
            return ok;
          }}
        />
      )}

      {/* Clean Failed / Timeout Nodes Confirm Modal */}
      {showCleanFailedConfirm && failedFilteredNodes.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowCleanFailedConfirm(false);
          }}
        >
          <div className="w-full max-w-sm bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <h3 className="text-[16px] font-semibold text-[#0B192E]">
                清理超时节点
              </h3>
              <button
                type="button"
                onClick={() => setShowCleanFailedConfirm(false)}
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 text-[14px] text-[#0B192E]">
              确认移除 {failedFilteredNodes.length} 个超时节点？
            </div>
            <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCleanFailedConfirm(false)}
                className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowCleanFailedConfirm(false);
                  void handleCleanFailedNodes();
                }}
                className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#DC2626] hover:bg-rose-700 transition-colors"
              >
                确认移除
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Domain -> IP Confirm Modal */}
      {showDomainConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowDomainConfirm(false);
          }}
        >
          <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <h3 className="text-[16px] font-semibold text-[#0B192E]">
                批量域名转 IP
              </h3>
              <button
                type="button"
                onClick={() => setShowDomainConfirm(false)}
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 text-[13px] text-[#0B192E] leading-relaxed">
              确认将当前 {domainNodes.length} 个域名节点解析并替换为 IP？
            </div>
            <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDomainConfirm(false)}
                className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const ids = domainNodes.map((n) => n.id);
                  setShowDomainConfirm(false);
                  void onConvertDomainToIp(ids);
                }}
                className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC]"
              >
                开始转换
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch IP -> Domain Restore Confirm Modal */}
      {showRestoreDomainConfirm && restorableNodes.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowRestoreDomainConfirm(false);
          }}
        >
          <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <h3 className="text-[16px] font-semibold text-[#0B192E]">
                批量恢复域名
              </h3>
              <button
                type="button"
                onClick={() => setShowRestoreDomainConfirm(false)}
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 text-[13px] text-[#0B192E] leading-relaxed">
              确认将当前 {restorableNodes.length} 个节点恢复为原域名？
            </div>
            <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRestoreDomainConfirm(false)}
                className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const ids = restorableNodes.map((n) => n.id);
                  setShowRestoreDomainConfirm(false);
                  void onRestoreDomain(ids);
                }}
                className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] transition-colors"
              >
                确认恢复
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cross-profile Transfer Node Modal (Single or Batch) */}
      {transferringNodes && transferringNodes.length > 0 && otherProfiles.length > 0 && (
        <TransferNodeModal
          nodes={transferringNodes}
          otherProfiles={otherProfiles}
          allProfiles={snapshot.allProfiles}
          onClose={() => setTransferringNodes(null)}
          onConfirm={async (targetProfileId, moveMode, targetGroups) => {
            const ids = transferringNodes.map((n) => n.id);
            const ok = await onTransferNodes(
              ids,
              targetProfileId,
              moveMode,
              targetGroups,
            );
            if (ok) {
              setTransferringNodes(null);
              if (moveMode) {
                setSelectedNodeIds((prev) => {
                  const next = new Set(prev);
                  ids.forEach((id) => next.delete(id));
                  return next;
                });
              }
            }
            return ok;
          }}
        />
      )}

      {/* Cross-profile Import Nodes Modal */}
      {showImportFromProfile && otherFullProfiles.length > 0 && (
        <ImportFromProfileModal
          otherProfiles={otherFullProfiles}
          currentGroupNames={groupNames}
          onClose={() => setShowImportFromProfile(false)}
          onConfirm={async (donor, nodeIds, targetGroups) => {
            const ok = await handleImportNodesFromOtherProfile(
              donor,
              nodeIds,
              targetGroups,
            );
            if (ok) setShowImportFromProfile(false);
            return ok;
          }}
        />
      )}

      {/* Add Pool Nodes Target Groups Picker Modal */}
      {showPoolTargetGroups && (
        <PoolTargetGroupsModal
          activeProfileName={activeName}
          selectedCount={selectedPoolKeys.size}
          groupNames={groupNames}
          onClose={() => setShowPoolTargetGroups(false)}
          onConfirm={async (chosenGroups) => {
            const keys = Array.from(selectedPoolKeys);
            const ok = await onAddFromPool(keys, activeId, chosenGroups);
            if (ok) {
              setShowPoolTargetGroups(false);
              setSelectedPoolKeys(new Set());
            }
            return ok;
          }}
        />
      )}

      {/* Add / Edit Node Subscription Modal */}
      {showSubModal && (
        <NodeSubscriptionModal
          existing={editingSub}
          groupNames={groupNames}
          onClose={() => {
            setShowSubModal(false);
            setEditingSub(null);
          }}
          onConfirm={async (name, url, prefix, groups) => {
            const ok = await onUpsertSub(
              {
                id: editingSub?.id ?? '',
                name,
                url,
                namePrefix: prefix,
                autoAddToGroups: groups,
                lastUpdatedAt: editingSub?.lastUpdatedAt ?? 0,
                nodeCount: editingSub?.nodeCount ?? 0,
                userinfo: editingSub?.userinfo ?? '',
              },
              true,
            );
            if (ok) {
              setShowSubModal(false);
              setEditingSub(null);
            }
            return ok;
          }}
        />
      )}

      {/* Delete Subscription Modal (仅删订阅(留节点) vs 删除并清理节点) */}
      {deletingSub && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDeletingSub(null);
          }}
        >
          <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <h3 className="text-[16px] font-semibold text-[#0B192E]">
                删除节点订阅
              </h3>
              <button
                type="button"
                onClick={() => setDeletingSub(null)}
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 text-[13px] text-[#0B192E] leading-relaxed">
              确定删除订阅「{deletingSub.name}」（关联 {deletingSub.nodeCount} 个节点）？
            </div>
            <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingSub(null)}
                className="px-3.5 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = deletingSub.id;
                  setDeletingSub(null);
                  void onDeleteSub(id, false);
                }}
                className="px-3.5 py-2 rounded-xl text-[13px] font-medium text-[#0062CC] hover:bg-[#007AFF]/12/60 transition-colors"
              >
                仅删订阅(留节点)
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = deletingSub.id;
                  setDeletingSub(null);
                  void onDeleteSub(id, true);
                }}
                className="px-3.5 py-2 rounded-xl text-[13px] font-medium text-white bg-[#DC2626] hover:bg-rose-700 transition-colors"
              >
                删除并清理节点
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bind Relay Modal */}
      {bindRelayInitialExits !== null && (
        <BindRelayModal
          entryCandidates={entryCandidates}
          nodes={proxies}
          initialExitIds={bindRelayInitialExits}
          onClose={() => setBindRelayInitialExits(null)}
          onBind={async (entry, exitIds) => {
            const ok = await handleBindRelay(entry, exitIds);
            if (ok) setBindRelayInitialExits(null);
            return ok;
          }}
        />
      )}
    </div>
  );
}

/* ============================================================================
 * Sub-modals
 * ========================================================================== */

function AddNodeModal({
  groupNames,
  onClose,
  onAddSubscription,
  onAddRaw,
}: {
  groupNames: string[];
  onClose: () => void;
  onAddSubscription: (
    name: string,
    url: string,
    prefix: string,
    groups: string[],
  ) => Promise<boolean>;
  onAddRaw: (raw: string, groups: string[]) => Promise<boolean>;
}) {
  const [tab, setTab] = useState<0 | 1 | 2>(0);
  const [subName, setSubName] = useState('');
  const [subUrl, setSubUrl] = useState('');
  const [subPrefix, setSubPrefix] = useState('');
  const [uriInput, setUriInput] = useState('');
  const [yamlInput, setYamlInput] = useState('');
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEscapeClose(true, onClose, busy);

  const toggleGroup = (g: string) => {
    setSelectedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(g)) next.delete(g);
      else next.add(g);
      return next;
    });
  };

  const canSubmit =
    tab === 0
      ? subUrl.trim().length > 0
      : tab === 1
        ? uriInput.trim().length > 0
        : yamlInput.trim().length > 0;

  const handleSubmit = async () => {
    if (!canSubmit || busy) return;
    setBusy(true);
    try {
      const chosenGroups = groupNames.filter((g) => selectedGroups.has(g));
      let ok = false;
      if (tab === 0) {
        ok = await onAddSubscription(
          subName.trim() || '节点订阅',
          subUrl.trim(),
          subPrefix,
          chosenGroups,
        );
      } else if (tab === 1) {
        ok = await onAddRaw(uriInput, chosenGroups);
      } else {
        ok = await onAddRaw(yamlInput, chosenGroups);
      }
      if (ok) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-2xl shadow-xl flex flex-col max-h-[85vh] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">添加节点</h3>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] disabled:opacity-45"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {/* 3 Tabs */}
          <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl p-1 grid grid-cols-3 gap-1">
            {[
              { idx: 0 as const, label: '订阅导入' },
              { idx: 1 as const, label: 'URI 链接' },
              { idx: 2 as const, label: 'YAML' },
            ].map((t) => (
              <button
                key={t.idx}
                type="button"
                onClick={() => setTab(t.idx)}
                className={`h-8 rounded-lg text-[12px] font-medium transition-colors ${
                  tab === t.idx
                    ? 'bg-white text-[#0062CC] font-semibold shadow-sm'
                    : 'text-[#334B68] hover:text-[#0B192E]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === 0 && (
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-[12px] font-medium text-[#334B68]">
                  订阅名称
                </label>
                <input
                  type="text"
                  value={subName}
                  onChange={(e) => setSubName(e.target.value)}
                  placeholder="备用机场 / 落地订阅"
                  className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[12px] font-medium text-[#334B68]">
                  订阅链接
                </label>
                <textarea
                  rows={2}
                  value={subUrl}
                  onChange={(e) => setSubUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white resize-none"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[12px] font-medium text-[#334B68]">
                  节点名称前缀（可选）
                </label>
                <input
                  type="text"
                  value={subPrefix}
                  onChange={(e) => setSubPrefix(e.target.value)}
                  placeholder="[备用] "
                  className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
                />
              </div>
            </div>
          )}

          {tab === 1 && (
            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[#334B68]">
                URI 链接（支持多行批量）
              </label>
              <textarea
                rows={6}
                value={uriInput}
                onChange={(e) => setUriInput(e.target.value)}
                placeholder={
                  'vless://uuid@example.com:443?security=tls#香港节点\ntrojan://password@example.com:443#日本节点'
                }
                className="w-full p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] leading-relaxed text-[#0B192E] placeholder:text-[#334B68]/50 focus:outline-none focus:border-[#007AFF] focus:bg-white"
              />
            </div>
          )}

          {tab === 2 && (
            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[#334B68]">
                节点 YAML（支持单/多节点）
              </label>
              <textarea
                rows={7}
                value={yamlInput}
                onChange={(e) => setYamlInput(e.target.value)}
                placeholder={[
                  '- name: 自建落地节点',
                  '  type: socks5',
                  '  server: 198.51.100.10',
                  '  port: 10808',
                  '  username: user',
                  '  password: pass',
                  '  udp: true',
                ].join('\n')}
                className="w-full p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] leading-relaxed text-[#0B192E] placeholder:text-[#334B68]/50 focus:outline-none focus:border-[#007AFF] focus:bg-white"
              />
            </div>
          )}

          {groupNames.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-[#334B68]">
                自动加入策略组（可选）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {groupNames.map((g) => {
                  const sel = selectedGroups.has(g);
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() => toggleGroup(g)}
                      className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                        sel
                          ? 'bg-[#ECFDF5] text-[#059669] border-[#059669]'
                          : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
                      }`}
                    >
                      {g}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E] disabled:opacity-45"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canSubmit || busy}
            onClick={() => void handleSubmit()}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45 disabled:pointer-events-none transition-colors"
          >
            {busy ? '处理中...' : tab === 0 ? '订阅并拉取' : '添加'}
          </button>
        </div>
      </div>
    </div>
  );
}

function EditNodeModal({
  node,
  entryCandidates,
  groupNames,
  initialMemberGroups,
  latency,
  onTestLatency,
  onTestSpeed,
  onCopyEgressIp,
  onCopyUri,
  onResolveDomain,
  onConvertToIp,
  onRestoreToDomain,
  onClose,
  onSaveBasic,
  onSaveYaml,
}: {
  node: ProxyNode;
  entryCandidates: string[];
  groupNames: string[];
  initialMemberGroups: string[];
  latency?: LatencyState;
  onTestLatency: () => void;
  onTestSpeed: () => void;
  onCopyEgressIp: (ip: string) => void;
  onCopyUri: () => void;
  onResolveDomain: (domain: string) => Promise<string[]>;
  onConvertToIp: (chosenIp: string) => Promise<void>;
  onRestoreToDomain: () => Promise<void>;
  onClose: () => void;
  onSaveBasic: (patch: {
    name: string;
    server: string;
    port: number;
    udp: boolean;
    dialerProxy: string | null;
    selectedGroups: Set<string>;
  }) => Promise<boolean>;
  onSaveYaml: (
    rawYaml: string,
    selectedGroups: Set<string>,
  ) => Promise<boolean>;
}) {
  const [tab, setTab] = useState<0 | 1>(0);
  const [name, setName] = useState(node.name);
  const [server, setServer] = useState(node.server);
  const [portText, setPortText] = useState(String(node.port));
  const [udp, setUdp] = useState(node.udp);
  const [dialerProxy, setDialerProxy] = useState(node.dialerProxy ?? '');
  const [rawYaml, setRawYaml] = useState(node.rawYaml);
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(
    () => new Set(initialMemberGroups),
  );
  const [saving, setSaving] = useState(false);

  const [resolving, setResolving] = useState(false);
  const [resolvedIps, setResolvedIps] = useState<string[]>([]);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const serverIsDomain = server.trim().length > 0 && !isIpLiteral(server);
  const effectiveOriginalDomain = !isIpLiteral(server)
    ? null
    : (node.originalDomain?.trim() || null);

  const triggerSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      if (tab === 0) {
        await onSaveBasic({
          name,
          server,
          port: Number(portText) || node.port,
          udp,
          dialerProxy: dialerProxy.trim() || null,
          selectedGroups,
        });
      } else {
        await onSaveYaml(rawYaml, selectedGroups);
      }
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.preventDefault();
        onClose();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void triggerSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleResolve = async (targetDomain: string) => {
    const cleanDomain = targetDomain.trim();
    if (!cleanDomain) return;
    setResolving(true);
    setResolveError(null);
    try {
      const ips = await onResolveDomain(cleanDomain);
      setResolvedIps(ips);
      if (ips.length === 0) setResolveError('未解析到可用 IP');
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : String(err));
    } finally {
      setResolving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-2xl shadow-xl flex flex-col max-h-[86vh] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <h3 className="text-[16px] font-semibold text-[#0B192E] shrink-0">
              编辑节点
            </h3>
            <LatencyChip
              latency={latency}
              onClick={(e) => {
                e.stopPropagation();
                onTestLatency();
              }}
            />
            <SpeedChip
              latency={latency}
              onClick={(e) => {
                e.stopPropagation();
                onTestSpeed();
              }}
            />
            <EgressIpChip
              egressIp={latency?.egressIp}
              onCopy={onCopyEgressIp}
            />
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onCopyUri}
              className="h-7 px-2.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-[#007AFF]/12/60 hover:border-[#007AFF] hover:text-[#0062CC] text-[12px] font-medium text-[#0B192E] inline-flex items-center gap-1 transition-colors"
            >
              <Copy className="w-3 h-3" />
              <span>复制链接</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {/* 2 Tabs */}
          <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl p-1 grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => setTab(0)}
              className={`h-8 rounded-lg text-[12px] font-medium transition-colors ${
                tab === 0
                  ? 'bg-white text-[#0062CC] font-semibold shadow-sm'
                  : 'text-[#334B68] hover:text-[#0B192E]'
              }`}
            >
              基础设置
            </button>
            <button
              type="button"
              onClick={() => setTab(1)}
              className={`h-8 rounded-lg text-[12px] font-medium transition-colors ${
                tab === 1
                  ? 'bg-white text-[#0062CC] font-semibold shadow-sm'
                  : 'text-[#334B68] hover:text-[#0B192E]'
              }`}
            >
              原始 YAML
            </button>
          </div>

          {tab === 0 ? (
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-[12px] font-medium text-[#334B68]">
                  节点名称
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] focus:outline-none focus:border-[#007AFF] focus:bg-white"
                />
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div className="col-span-2 space-y-1">
                  <label className="text-[12px] font-medium text-[#334B68]">
                    服务器地址
                  </label>
                  <input
                    type="text"
                    value={server}
                    onChange={(e) => {
                      setServer(e.target.value);
                      setResolvedIps([]);
                      setResolveError(null);
                    }}
                    className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[13px] text-[#0B192E] focus:outline-none focus:border-[#007AFF] focus:bg-white"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[12px] font-medium text-[#334B68]">
                    端口
                  </label>
                  <input
                    type="text"
                    value={portText}
                    onChange={(e) =>
                      setPortText(e.target.value.replace(/\D+/g, ''))
                    }
                    className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[13px] text-[#0B192E] focus:outline-none focus:border-[#007AFF] focus:bg-white"
                  />
                </div>
              </div>

              {/* Domain <-> Candidate IP Resolution & Restoration */}
              {(serverIsDomain || Boolean(effectiveOriginalDomain)) && (
                <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] space-y-2">
                  {effectiveOriginalDomain ? (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] text-[#334B68] truncate min-w-0">
                        原域名：<span className="font-mono text-[#0B192E]">{effectiveOriginalDomain}</span>
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={resolving}
                          onClick={() => void handleResolve(effectiveOriginalDomain)}
                          className="text-[12px] font-medium text-[#0062CC] hover:underline disabled:opacity-50"
                        >
                          {resolving ? '解析中...' : '解析其他 IP'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void onRestoreToDomain()}
                          className="px-2.5 py-1 rounded-lg bg-[#007AFF]/12 hover:bg-sky-200/70 text-[#0062CC] text-[12px] font-semibold transition-colors"
                        >
                          恢复域名
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] text-[#334B68]">
                        域名解析候选 IP
                      </span>
                      <button
                        type="button"
                        disabled={resolving}
                        onClick={() => void handleResolve(server)}
                        className="text-[12px] font-medium text-[#0062CC] hover:underline disabled:opacity-50"
                      >
                        {resolving ? '解析中...' : '解析域名'}
                      </button>
                    </div>
                  )}
                  {resolveError && (
                    <div className="text-[12px] text-[#DC2626]">{resolveError}</div>
                  )}
                  {resolvedIps.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {resolvedIps.map((ip) => (
                        <button
                          key={ip}
                          type="button"
                          onClick={() => void onConvertToIp(ip)}
                          className="px-2.5 py-1 rounded-lg bg-[#ECFDF5] hover:bg-emerald-100 border border-[#059669]/40 font-mono text-[12px] font-semibold text-[#059669] transition-colors"
                        >
                          {ip}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Group Memberships */}
              {groupNames.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[12px] font-medium text-[#334B68]">
                    所属策略组
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {groupNames.map((g) => {
                      const sel = selectedGroups.has(g);
                      return (
                        <button
                          key={g}
                          type="button"
                          onClick={() =>
                            setSelectedGroups((prev) => {
                              const next = new Set(prev);
                              if (next.has(g)) next.delete(g);
                              else next.add(g);
                              return next;
                            })
                          }
                          className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                            sel
                              ? 'bg-[#ECFDF5] text-[#059669] border-[#059669]'
                              : 'bg-[#F8FAFC] text-[#334B68] border-[#E2E8F0] hover:text-[#0B192E]'
                          }`}
                        >
                          {g}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Relay Pre-Proxy Picker */}
              <div className="space-y-1.5">
                <label className="text-[12px] font-medium text-[#334B68]">
                  中转前置
                </label>
                <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => setDialerProxy('')}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                      dialerProxy.trim() === ''
                        ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                        : 'bg-[#F8FAFC] text-[#334B68] border-[#E2E8F0] hover:text-[#0B192E]'
                    }`}
                  >
                    不中转
                  </button>
                  {entryCandidates
                    .filter((c) => c !== node.name)
                    .map((c) => {
                      const sel = dialerProxy === c;
                      return (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setDialerProxy(c)}
                          className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                            sel
                              ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                              : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
                          }`}
                        >
                          {c}
                        </button>
                      );
                    })}
                </div>
                <input
                  type="text"
                  value={dialerProxy}
                  onChange={(e) => setDialerProxy(e.target.value)}
                  placeholder="留空直连"
                  className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
                />
              </div>

              {/* UDP Switch */}
              <div className="px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-between">
                <span className="text-[13px] font-medium text-[#0B192E]">
                  启用 UDP 转发
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={udp}
                  onClick={() => setUdp((v) => !v)}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors ${
                    udp ? 'bg-[#059669]' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                      udp ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <label className="text-[12px] font-medium text-[#334B68]">
                原始节点 YAML
              </label>
              <textarea
                rows={10}
                value={rawYaml}
                onChange={(e) => setRawYaml(e.target.value)}
                className="w-full p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] leading-relaxed text-[#0B192E] focus:outline-none focus:border-[#007AFF] focus:bg-white"
              />
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E] disabled:opacity-45"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void triggerSave()}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45 transition-colors"
          >
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}

function BatchGroupModal({
  selectedCount,
  groupNames,
  onClose,
  onConfirm,
}: {
  selectedCount: number;
  groupNames: string[];
  onClose: () => void;
  onConfirm: (chosenGroups: string[], addMode: boolean) => Promise<boolean>;
}) {
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set());
  const [addMode, setAddMode] = useState(true);
  const [busy, setBusy] = useState(false);

  useEscapeClose(true, onClose, busy);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">
            批量策略组归属（{selectedCount} 个节点）
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setAddMode(true)}
              className={`h-8 rounded-xl border text-[12px] font-medium transition-colors ${
                addMode
                  ? 'bg-[#ECFDF5] text-[#059669] border-[#059669]'
                  : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0]'
              }`}
            >
              加入策略组
            </button>
            <button
              type="button"
              onClick={() => setAddMode(false)}
              className={`h-8 rounded-xl border text-[12px] font-medium transition-colors ${
                !addMode
                  ? 'bg-[#FEE2E2]/60 text-[#DC2626] border-[#DC2626]'
                  : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0]'
              }`}
            >
              移出策略组
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5 max-h-44 overflow-y-auto">
            {groupNames.map((g) => {
              const sel = selectedGroups.has(g);
              return (
                <button
                  key={g}
                  type="button"
                  onClick={() =>
                    setSelectedGroups((prev) => {
                      const next = new Set(prev);
                      if (next.has(g)) next.delete(g);
                      else next.add(g);
                      return next;
                    })
                  }
                  className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                    sel
                      ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                      : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
                  }`}
                >
                  {g}
                </button>
              );
            })}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={selectedGroups.size === 0 || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(
                  groupNames.filter((g) => selectedGroups.has(g)),
                  addMode,
                );
              } finally {
                setBusy(false);
              }
            }}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45 transition-colors"
          >
            {busy ? '处理中...' : '确认'}
          </button>
        </div>
      </div>
    </div>
  );
}

function BatchRenameModal({
  selectedNodes,
  onClose,
  onConfirm,
}: {
  selectedNodes: ProxyNode[];
  onClose: () => void;
  onConfirm: (
    prefix: string,
    findText: string,
    replaceText: string,
  ) => Promise<boolean>;
}) {
  const [prefix, setPrefix] = useState('');
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [busy, setBusy] = useState(false);

  useEscapeClose(true, onClose, busy);

  const previewNames = useMemo(
    () =>
      selectedNodes.slice(0, 3).map((n) => {
        let next = n.name;
        if (findText) next = next.split(findText).join(replaceText);
        if (prefix) next = `${prefix}${next}`;
        return { before: n.name, after: next.trim() || n.name };
      }),
    [selectedNodes, prefix, findText, replaceText],
  );

  const canApply = prefix.length > 0 || findText.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">
            批量改名（{selectedNodes.length} 个节点）
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[#334B68]">
              添加前缀
            </label>
            <input
              type="text"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder="[备用] "
              className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[12px] font-medium text-[#334B68]">
                查找内容
              </label>
              <input
                type="text"
                value={findText}
                onChange={(e) => setFindText(e.target.value)}
                placeholder="原文本"
                className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[12px] font-medium text-[#334B68]">
                替换为
              </label>
              <input
                type="text"
                value={replaceText}
                onChange={(e) => setReplaceText(e.target.value)}
                placeholder="留空即删除"
                className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
              />
            </div>
          </div>

          {canApply && (
            <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] space-y-1">
              {previewNames.map((p, i) => (
                <div
                  key={i}
                  className="font-mono text-[12px] text-[#334B68] truncate"
                >
                  {p.before} → <span className="text-[#0B192E]">{p.after}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canApply || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(prefix, findText, replaceText);
              } finally {
                setBusy(false);
              }
            }}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45 transition-colors"
          >
            {busy ? '处理中...' : '应用改名'}
          </button>
        </div>
      </div>
    </div>
  );
}

function BatchRebindRelayModal({
  count,
  entryCandidates,
  onClose,
  onConfirm,
}: {
  count: number;
  entryCandidates: string[];
  onClose: () => void;
  onConfirm: (entryProxy: string) => Promise<boolean>;
}) {
  const [entryProxy, setEntryProxy] = useState(entryCandidates[0] ?? '');
  const [busy, setBusy] = useState(false);

  useEscapeClose(true, onClose, busy);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">
            批量换绑入口（{count} 项）
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
            {entryCandidates.map((c) => {
              const sel = entryProxy === c;
              return (
                <button
                  key={c}
                  type="button"
                  onClick={() => setEntryProxy(c)}
                  className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                    sel
                      ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                      : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
                  }`}
                >
                  {c}
                </button>
              );
            })}
          </div>
          <input
            type="text"
            value={entryProxy}
            onChange={(e) => setEntryProxy(e.target.value)}
            placeholder="入口节点或策略组名"
            className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] text-[#0B192E] focus:outline-none focus:border-[#007AFF] focus:bg-white"
          />
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!entryProxy.trim() || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(entryProxy.trim());
              } finally {
                setBusy(false);
              }
            }}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45 transition-colors"
          >
            {busy ? '换绑中...' : '确认换绑'}
          </button>
        </div>
      </div>
    </div>
  );
}

function NodeSubscriptionModal({
  existing,
  groupNames,
  onClose,
  onConfirm,
}: {
  existing: NodeSubscription | null;
  groupNames: string[];
  onClose: () => void;
  onConfirm: (
    name: string,
    url: string,
    prefix: string,
    groups: string[],
  ) => Promise<boolean>;
}) {
  const [name, setName] = useState(existing?.name ?? '');
  const [url, setUrl] = useState(existing?.url ?? '');
  const [prefix, setPrefix] = useState(existing?.namePrefix ?? '');
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(
    () => new Set(existing?.autoAddToGroups ?? []),
  );
  const [busy, setBusy] = useState(false);

  useEscapeClose(true, onClose, busy);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">
            {existing ? '编辑节点订阅' : '添加节点订阅'}
          </h3>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] disabled:opacity-45"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[#334B68]">
              订阅名称
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="备用机场 / 落地节点"
              className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[#334B68]">
              订阅链接
            </label>
            <textarea
              rows={2}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://..."
              className="w-full p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white resize-none"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[#334B68]">
              节点名称前缀（可选）
            </label>
            <input
              type="text"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder="[备用] "
              className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
            />
          </div>

          {groupNames.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-[#334B68]">
                自动加入策略组（可选）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {groupNames.map((g) => {
                  const sel = selectedGroups.has(g);
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() =>
                        setSelectedGroups((prev) => {
                          const next = new Set(prev);
                          if (next.has(g)) next.delete(g);
                          else next.add(g);
                          return next;
                        })
                      }
                      className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                        sel
                          ? 'bg-[#ECFDF5] text-[#059669] border-[#059669]'
                          : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
                      }`}
                    >
                      {g}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E] disabled:opacity-45"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!url.trim() || busy}
            onClick={async () => {
              setBusy(true);
              try {
                const ok = await onConfirm(
                  name.trim() || '节点订阅',
                  url.trim(),
                  prefix,
                  groupNames.filter((g) => selectedGroups.has(g)),
                );
                if (ok) onClose();
              } finally {
                setBusy(false);
              }
            }}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45 transition-colors"
          >
            {busy ? '拉取中...' : '保存并拉取'}
          </button>
        </div>
      </div>
    </div>
  );
}

function BindRelayModal({
  entryCandidates,
  nodes,
  initialExitIds,
  onClose,
  onBind,
}: {
  entryCandidates: string[];
  nodes: ProxyNode[];
  initialExitIds: string[];
  onClose: () => void;
  onBind: (entryProxy: string, exitIds: string[]) => Promise<boolean>;
}) {
  const [entryProxy, setEntryProxy] = useState(entryCandidates[0] ?? '');
  const [selectedExitIds, setSelectedExitIds] = useState<Set<string>>(
    () => new Set(initialExitIds),
  );
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  useEscapeClose(true, onClose, busy);

  const availableExits = useMemo(() => {
    const q = search.trim().toLowerCase();
    return nodes.filter((n) => {
      if (n.name === entryProxy) return false;
      if (!q) return true;
      return (
        n.name.toLowerCase().includes(q) || n.server.toLowerCase().includes(q)
      );
    });
  }, [nodes, entryProxy, search]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-2xl shadow-xl flex flex-col max-h-[85vh] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">
            绑定节点中转
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          <div className="space-y-2">
            <div className="text-[12px] font-medium text-[#334B68]">
              1. 选择入口前置代理
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
              {entryCandidates.map((c) => {
                const sel = entryProxy === c;
                return (
                  <button
                    key={c}
                    type="button"
                    onClick={() => {
                      setEntryProxy(c);
                      setSelectedExitIds((prev) => {
                        const next = new Set(prev);
                        nodes
                          .filter((n) => n.name === c)
                          .forEach((n) => next.delete(n.id));
                        return next;
                      });
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                      sel
                        ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                        : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
                    }`}
                  >
                    {c}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[#334B68]">
                2. 多选出口落地节点 ({selectedExitIds.size})
              </span>
              {availableExits.length > 0 && (
                <div className="flex items-center gap-2 text-[12px]">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedExitIds(new Set(availableExits.map((n) => n.id)))
                    }
                    className="text-[#0062CC] hover:underline font-medium"
                  >
                    全选
                  </button>
                  {selectedExitIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedExitIds(new Set())}
                      className="text-[#334B68] hover:text-[#DC2626]"
                    >
                      清空
                    </button>
                  )}
                </div>
              )}
            </div>

            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="筛选出口节点..."
              className="w-full h-8 px-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[12px] text-[#0B192E] placeholder:text-[#334B68] focus:outline-none focus:border-[#007AFF] focus:bg-white"
            />

            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
              {availableExits.map((n) => {
                const sel = selectedExitIds.has(n.id);
                const existingRelay = n.dialerProxy?.trim();
                return (
                  <div
                    key={n.id}
                    onClick={() =>
                      setSelectedExitIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(n.id)) next.delete(n.id);
                        else next.add(n.id);
                        return next;
                      })
                    }
                    className={`px-3 py-2 rounded-xl border cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                      sel
                        ? 'bg-[#ECFDF5] border-[#059669]'
                        : 'bg-[#F8FAFC] border-[#E2E8F0] hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                          sel
                            ? 'bg-[#059669] border-[#059669] text-white'
                            : 'bg-white border-slate-300'
                        }`}
                      >
                        {sel && <Check className="w-3 h-3 stroke-[2.5]" />}
                      </span>
                      <span
                        className={`text-[13px] font-medium truncate ${
                          sel ? 'text-[#059669]' : 'text-[#0B192E]'
                        }`}
                      >
                        {n.name}
                      </span>
                      {existingRelay && (
                        <span className="px-1.5 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] font-mono text-[12px] font-semibold shrink-0">
                          中转: {existingRelay}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[12px] text-[#334B68] shrink-0">
                      {n.type.toUpperCase()}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!entryProxy || selectedExitIds.size === 0 || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onBind(entryProxy, Array.from(selectedExitIds));
              } finally {
                setBusy(false);
              }
            }}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45 transition-colors"
          >
            {busy ? '绑定中...' : '绑定中转'}
          </button>
        </div>
      </div>
    </div>
  );
}

function TransferNodeModal({
  nodes,
  otherProfiles,
  allProfiles,
  onClose,
  onConfirm,
}: {
  nodes: ProxyNode[];
  otherProfiles: ProfileMeta[];
  allProfiles: SplitProfile[];
  onClose: () => void;
  onConfirm: (
    targetProfileId: string,
    moveMode: boolean,
    targetGroups: string[],
  ) => Promise<boolean>;
}) {
  const [targetId, setTargetId] = useState(otherProfiles[0]?.id ?? '');
  const [moveMode, setMoveMode] = useState(false);
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEscapeClose(true, onClose, busy);

  const targetFull = useMemo(
    () => allProfiles.find((p) => p.meta.id === targetId) ?? null,
    [allProfiles, targetId],
  );
  const targetGroupNames = useMemo(
    () => targetFull?.proxyGroups.map((g) => g.name) ?? [],
    [targetFull],
  );

  useEffect(() => {
    setSelectedGroups(new Set());
  }, [targetId]);

  const headerLabel =
    nodes.length === 1
      ? `节点：${nodes[0].name}`
      : `已选 ${nodes.length} 个节点`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">
            跨配置转移节点
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="text-[13px] font-semibold text-[#0B192E] truncate">
            {headerLabel}
          </div>

          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#334B68]">
              1. 操作方式
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMoveMode(false)}
                className={`h-9 rounded-xl border text-[12px] font-medium transition-colors ${
                  !moveMode
                    ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                    : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0]'
                }`}
              >
                复制到目标配置
              </button>
              <button
                type="button"
                onClick={() => setMoveMode(true)}
                className={`h-9 rounded-xl border text-[12px] font-medium transition-colors ${
                  moveMode
                    ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                    : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0]'
                }`}
              >
                移动到目标配置
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#334B68]">
              2. 目标配置
            </div>
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {otherProfiles.map((p) => {
                const sel = p.id === targetId;
                return (
                  <div
                    key={p.id}
                    onClick={() => setTargetId(p.id)}
                    className={`px-3.5 py-2 rounded-xl border cursor-pointer flex items-center justify-between transition-colors ${
                      sel
                        ? 'bg-[#007AFF]/12/60 border-[#007AFF] text-[#0062CC]'
                        : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0B192E]'
                    }`}
                  >
                    <span className="text-[13px] font-medium truncate">
                      {p.name}
                    </span>
                    <span className="font-mono text-[12px] text-[#334B68]">
                      {p.nodeCount} 节点
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {targetGroupNames.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-[#334B68]">
                3. 自动加入目标策略组（可选）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {targetGroupNames.map((g) => {
                  const sel = selectedGroups.has(g);
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() =>
                        setSelectedGroups((prev) => {
                          const next = new Set(prev);
                          if (next.has(g)) next.delete(g);
                          else next.add(g);
                          return next;
                        })
                      }
                      className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                        sel
                          ? 'bg-[#ECFDF5] text-[#059669] border-[#059669]'
                          : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0]'
                      }`}
                    >
                      {g}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!targetId || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(
                  targetId,
                  moveMode,
                  targetGroupNames.filter((g) => selectedGroups.has(g)),
                );
              } finally {
                setBusy(false);
              }
            }}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45"
          >
            {busy ? '处理中...' : moveMode ? '移动过去' : '复制过去'}
          </button>
        </div>
      </div>
    </div>
  );
}

function ImportFromProfileModal({
  otherProfiles,
  currentGroupNames,
  onClose,
  onConfirm,
}: {
  otherProfiles: SplitProfile[];
  currentGroupNames: string[];
  onClose: () => void;
  onConfirm: (
    donor: SplitProfile,
    nodeIds: string[],
    targetGroups: string[],
  ) => Promise<boolean>;
}) {
  const [sourceId, setSourceId] = useState(otherProfiles[0]?.meta.id ?? '');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEscapeClose(true, onClose, busy);

  const donor = useMemo(
    () =>
      otherProfiles.find((p) => p.meta.id === sourceId) ?? otherProfiles[0],
    [otherProfiles, sourceId],
  );

  useEffect(() => {
    setSelectedIds(new Set());
  }, [sourceId]);

  if (!donor) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-2xl shadow-xl flex flex-col max-h-[85vh] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">
            跨配置引入节点
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#334B68]">
              1. 来源配置
            </div>
            <div className="flex flex-wrap gap-1.5">
              {otherProfiles.map((p) => (
                <button
                  key={p.meta.id}
                  type="button"
                  onClick={() => setSourceId(p.meta.id)}
                  className={`px-3 py-1.5 rounded-lg text-[12px] font-medium border transition-colors ${
                    p.meta.id === donor.meta.id
                      ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                      : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0]'
                  }`}
                >
                  {p.meta.name}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[#334B68]">
                2. 勾选节点 ({selectedIds.size}/{donor.proxies.length})
              </span>
              {donor.proxies.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds(
                      selectedIds.size === donor.proxies.length
                        ? new Set()
                        : new Set(donor.proxies.map((n) => n.id)),
                    )
                  }
                  className="text-[12px] font-medium text-[#0062CC] hover:underline"
                >
                  {selectedIds.size === donor.proxies.length ? '全不选' : '全选'}
                </button>
              )}
            </div>

            {donor.proxies.length === 0 ? (
              <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[12px] text-[#334B68] text-center">
                该配置暂无节点
              </div>
            ) : (
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {donor.proxies.map((n) => {
                  const sel = selectedIds.has(n.id);
                  return (
                    <div
                      key={n.id}
                      onClick={() =>
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(n.id)) next.delete(n.id);
                          else next.add(n.id);
                          return next;
                        })
                      }
                      className={`px-3 py-2 rounded-xl border cursor-pointer flex items-center justify-between transition-colors ${
                        sel
                          ? 'bg-[#ECFDF5] border-[#059669]'
                          : 'bg-[#F8FAFC] border-[#E2E8F0] hover:border-slate-300'
                      }`}
                    >
                      <div className="min-w-0">
                        <div
                          className={`text-[13px] font-medium truncate ${
                            sel ? 'text-[#059669]' : 'text-[#0B192E]'
                          }`}
                        >
                          {n.name}
                        </div>
                        <div className="font-mono text-[12px] text-[#334B68] truncate">
                          {formatHostPort(n.server, n.port)}
                        </div>
                      </div>
                      <span className="font-mono text-[12px] text-[#334B68] shrink-0">
                        {n.type.toUpperCase()}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {currentGroupNames.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[12px] font-medium text-[#334B68]">
                3. 自动加入当前策略组（可选）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {currentGroupNames.map((g) => {
                  const sel = selectedGroups.has(g);
                  return (
                    <button
                      key={g}
                      type="button"
                      onClick={() =>
                        setSelectedGroups((prev) => {
                          const next = new Set(prev);
                          if (next.has(g)) next.delete(g);
                          else next.add(g);
                          return next;
                        })
                      }
                      className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                        sel
                          ? 'bg-[#ECFDF5] text-[#059669] border-[#059669]'
                          : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0]'
                      }`}
                    >
                      {g}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={selectedIds.size === 0 || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(
                  donor,
                  Array.from(selectedIds),
                  currentGroupNames.filter((g) => selectedGroups.has(g)),
                );
              } finally {
                setBusy(false);
              }
            }}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45"
          >
            {busy ? '引入中...' : `引入 (${selectedIds.size})`}
          </button>
        </div>
      </div>
    </div>
  );
}

function PoolTargetGroupsModal({
  activeProfileName,
  selectedCount,
  groupNames,
  onClose,
  onConfirm,
}: {
  activeProfileName: string;
  selectedCount: number;
  groupNames: string[];
  onClose: () => void;
  onConfirm: (chosenGroups: string[]) => Promise<boolean>;
}) {
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEscapeClose(true, onClose, busy);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">
            加入「{activeProfileName}」
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <div className="text-[13px] text-[#334B68]">
            已选 {selectedCount} 个节点，可选择自动填入的策略组：
          </div>
          <div className="flex flex-wrap gap-1.5">
            {groupNames.map((g) => {
              const sel = selectedGroups.has(g);
              return (
                <button
                  key={g}
                  type="button"
                  onClick={() =>
                    setSelectedGroups((prev) => {
                      const next = new Set(prev);
                      if (next.has(g)) next.delete(g);
                      else next.add(g);
                      return next;
                    })
                  }
                  className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                    sel
                      ? 'bg-[#ECFDF5] text-[#059669] border-[#059669]'
                      : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
                  }`}
                >
                  {g}
                </button>
              );
            })}
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm(groupNames.filter((g) => selectedGroups.has(g)));
              } finally {
                setBusy(false);
              }
            }}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#059669] hover:bg-[#047857] disabled:opacity-45 transition-colors"
          >
            {busy ? '加入中...' : '确认加入'}
          </button>
        </div>
      </div>
    </div>
  );
}
