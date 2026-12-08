import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  FolderKanban,
  FolderOpen,
  GitFork,
  Globe,
  ListFilter,
  RefreshCw,
  Share2,
  type LucideIcon,
} from 'lucide-react';
import { api, formatError } from './api';
import type {
  AppModule,
  GlobalPoolNode,
  LatencyState,
  NodeSubscription,
  PoolSnapshot,
  ProxyGroupEntry,
  ProxyNode,
  SpeedtestMode,
  SpeedtestProgressEvent,
  SpeedtestProgressSummary,
  SpeedtestSettings,
  SplitProfile,
} from './types';
import { ProfilesTab } from './components/ProfilesTab';
import { NodesTab } from './components/NodesTab';
import { GroupsTab } from './components/GroupsTab';
import { RulesTab } from './components/RulesTab';
import { ExportTab } from './components/ExportTab';
import { SyncTab } from './components/SyncTab';

const SAMPLE_CLASH_YAML = `mixed-port: 7890
allow-lan: false
mode: rule
log-level: info
ipv6: true
dns:
  enable: true
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  nameserver:
    - https://doh.pub/dns-query
    - https://dns.alidns.com/dns-query

proxies:
  - name: "香港 IPLC 01"
    type: vless
    server: hk01.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    tls: true
    udp: true
    flow: xtls-rprx-vision
    servername: www.cloudflare.com
    client-fingerprint: chrome
  - name: "新加坡高速 02"
    type: trojan
    server: sg02.example.com
    port: 443
    password: demo-trojan-password
    sni: sg02.example.com
    udp: true
  - name: "日本东京 03"
    type: hysteria2
    server: jp03.example.com
    port: 8443
    password: demo-hy2-password
    sni: jp03.example.com
    udp: true
  - name: "美国住宅家宽落地"
    type: socks5
    server: 198.51.100.25
    port: 10808
    username: homeuser
    password: homepassword
    udp: true
    dialer-proxy: "♻️ 自动测速"

proxy-groups:
  - name: "🚀 节点选择"
    type: select
    proxies:
      - "♻️ 自动测速"
      - "🏠 家宽落地"
      - "香港 IPLC 01"
      - "新加坡高速 02"
      - "日本东京 03"
      - DIRECT
  - name: "♻️ 自动测速"
    type: url-test
    url: https://www.gstatic.com/generate_204
    interval: 300
    proxies:
      - "香港 IPLC 01"
      - "新加坡高速 02"
      - "日本东京 03"
  - name: "🏠 家宽落地"
    type: select
    proxies:
      - "美国住宅家宽落地"

rules:
  - DOMAIN-SUFFIX,openai.com,🏠 家宽落地
  - DOMAIN-SUFFIX,claude.ai,🏠 家宽落地
  - DOMAIN-SUFFIX,github.com,🚀 节点选择
  - DOMAIN-SUFFIX,google.com,🚀 节点选择
  - GEOIP,LAN,DIRECT,no-resolve
  - GEOIP,CN,DIRECT
  - MATCH,🚀 节点选择
`;

const CHICK_GRID = [
  '.......OO.......',
  '......OYYO......',
  '...OOOOYYOOOO...',
  '..OYYLLLLLLYYO..',
  '.OYYLLLLYYYYYYO.',
  '.OYYYYYYYYYYYYO.',
  '.OYYEWYYYYEWYYO.',
  '.OYYEEYBBYEEYYO.',
  '.OYYPYYBBYYPYYO.',
  '.OOYYYYYYYYYYOO.',
  'OYSYYYYYYYYYYSYO',
  'OYSSYYYYYYYYSSYO',
  '.OOYSYYYYYYSYOO.',
  '...OOYYYYYYOO...',
  '....OBO..OBO....',
  '...OBBO..OBBO...',
];

const CHICK_COLORS: Record<string, string> = {
  O: '#4A2C1D',
  Y: '#FFD43B',
  L: '#FFF3A1',
  S: '#F5A623',
  E: '#1F1612',
  W: '#FFFFFF',
  B: '#FF7A1A',
  P: '#FF8FA3',
};

const PixelChickLogo: React.FC = () => (
  <svg
    viewBox="0 0 24 24"
    className="w-7 h-7 rounded-lg border border-[#BAE6FD] shrink-0"
    shapeRendering="crispEdges"
    aria-hidden="true"
  >
    <rect x="0" y="0" width="24" height="11" fill="#E0F2FE" />
    <rect x="0" y="11" width="24" height="2" fill="#BAE6FD" />
    <rect x="0" y="13" width="24" height="6" fill="#FFFBEB" />
    <rect x="0" y="19" width="24" height="5" fill="#FEF3C7" />
    {CHICK_GRID.map((row, r) =>
      row.split('').map((ch, c) => {
        const fill = CHICK_COLORS[ch];
        if (!fill) return null;
        return (
          <rect
            key={`${r}-${c}`}
            x={4 + c}
            y={4 + r}
            width={1.04}
            height={1.04}
            fill={fill}
          />
        );
      }),
    )}
  </svg>
);

const SPEEDTEST_MODE_KEY = 'cb_speedtest_mode';
const SPEEDTEST_SETTINGS_KEY = 'cb_speedtest_settings';

const DEFAULT_SPEEDTEST_SETTINGS: SpeedtestSettings = {
  latencyUrl: 'https://cp.cloudflare.com/generate_204',
  downloadUrl: 'https://speed.cloudflare.com/__down?bytes=50000000',
  timeoutMs: 5000,
  durationMs: 6000,
  threads: 8,
};

function loadInitialSpeedtestMode(): SpeedtestMode {
  try {
    const raw = localStorage.getItem(SPEEDTEST_MODE_KEY);
    if (raw === 'latency' || raw === 'full' || raw === 'tcping') {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return 'latency';
}

function loadInitialSpeedtestSettings(): SpeedtestSettings {
  try {
    const raw = localStorage.getItem(SPEEDTEST_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SpeedtestSettings>;
      return {
        latencyUrl:
          typeof parsed.latencyUrl === 'string' && parsed.latencyUrl.trim()
            ? parsed.latencyUrl.trim()
            : DEFAULT_SPEEDTEST_SETTINGS.latencyUrl,
        downloadUrl:
          typeof parsed.downloadUrl === 'string' && parsed.downloadUrl.trim()
            ? parsed.downloadUrl.trim()
            : DEFAULT_SPEEDTEST_SETTINGS.downloadUrl,
        timeoutMs:
          typeof parsed.timeoutMs === 'number' && parsed.timeoutMs >= 1000
            ? parsed.timeoutMs
            : DEFAULT_SPEEDTEST_SETTINGS.timeoutMs,
        durationMs:
          typeof parsed.durationMs === 'number' && parsed.durationMs >= 2000
            ? parsed.durationMs
            : DEFAULT_SPEEDTEST_SETTINGS.durationMs,
        threads: parsed.threads === 1 ? 1 : 8,
      };
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_SPEEDTEST_SETTINGS;
}

function settleCancelledMap(
  prev: Record<string, LatencyState>,
  keysToSettle: Iterable<string>,
): Record<string, LatencyState> {
  const next = { ...prev };
  for (const k of keysToSettle) {
    const cur = next[k];
    if (!cur?.testing) continue;
    if (typeof cur.latencyMs === 'number') {
      next[k] = { ...cur, testing: false, phase: 'done' };
    } else {
      delete next[k];
    }
  }
  return next;
}

interface ActiveSpeedtestRun {
  requestId: string;
  scope: 'active' | 'pool';
  total: number;
  targetKeys: Set<string>;
  auxKeys: Set<string>;
  doneKeys: Set<string>;
  keyToNodeId: Map<string, string>;
  keyToNodeName: Map<string, string>;
  streamFinal: Map<string, LatencyState>;
  cancelled: boolean;
}

export function App() {
  const [snapshot, setSnapshot] = useState<PoolSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<AppModule>('profiles');

  const [latencies, setLatencies] = useState<Record<string, LatencyState>>({});
  const [testingLatency, setTestingLatency] = useState(false);
  const [latencyProgress, setLatencyProgress] =
    useState<SpeedtestProgressSummary | null>(null);

  const [poolLatencies, setPoolLatencies] = useState<Record<string, LatencyState>>({});
  const [testingPool, setTestingPool] = useState(false);
  const [poolProgress, setPoolProgress] =
    useState<SpeedtestProgressSummary | null>(null);

  const [speedtestMode, setSpeedtestMode] = useState<SpeedtestMode>(
    loadInitialSpeedtestMode,
  );
  const [speedtestSettings, setSpeedtestSettings] = useState<SpeedtestSettings>(
    loadInitialSpeedtestSettings,
  );

  const activeRunRef = useRef<ActiveSpeedtestRun | null>(null);
  const [fileDragActive, setFileDragActive] = useState(false);

  const [toast, setToast] = useState<{
    id: number;
    text: string;
    isError?: boolean;
    undoFn?: () => void | Promise<void>;
  } | null>(null);

  const notify = useCallback((text: string, isError = false) => {
    setToast({ id: Date.now(), text, isError });
  }, []);

  const notifyWithUndo = useCallback(
    (text: string, undoFn: () => void | Promise<void>) => {
      setToast({ id: Date.now(), text, isError: false, undoFn });
    },
    [],
  );

  useEffect(() => {
    if (!toast) return;
    const durationMs = toast.undoFn ? 6000 : 2500;
    const timer = window.setTimeout(() => {
      setToast((cur) => (cur?.id === toast.id ? null : cur));
    }, durationMs);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const refreshSnapshot = useCallback(async () => {
    try {
      const snap = await api.getSnapshot();
      setSnapshot(snap);
    } catch (err) {
      notify(formatError(err), true);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void refreshSnapshot();

    let unlistenFn: (() => void) | undefined;
    listen('snapshot-updated', () => {
      void refreshSnapshot();
    })
      .then((fn) => {
        unlistenFn = fn;
      })
      .catch(() => {
        // Ignore outside Tauri runtime
      });

    return () => {
      unlistenFn?.();
    };
  }, [refreshSnapshot]);

  const runSnapshotAction = useCallback(
    async (
      fn: () => Promise<PoolSnapshot>,
      successMsg?: string,
    ): Promise<boolean> => {
      try {
        const next = await fn();
        setSnapshot(next);
        if (successMsg) notify(successMsg);
        return true;
      } catch (err) {
        notify(formatError(err), true);
        return false;
      }
    },
    [notify],
  );

  const handleSelectProfile = useCallback(
    async (profileId: string): Promise<boolean> => {
      if (activeRunRef.current?.scope === 'active') {
        activeRunRef.current.cancelled = true;
        activeRunRef.current = null;
        setTestingLatency(false);
        setLatencyProgress(null);
        void api.cancelNodesSpeedtest().catch(() => {});
      }
      setLatencies({});
      return runSnapshotAction(() => api.selectProfile(profileId));
    },
    [runSnapshotAction],
  );

  const handleSaveProfile = useCallback(
    async (profile: SplitProfile, desc?: string): Promise<boolean> => {
      return runSnapshotAction(() => api.saveActiveProfile(profile, desc));
    },
    [runSnapshotAction],
  );

  const handleSaveProfileWithUndo = useCallback(
    async (
      prevProfile: SplitProfile,
      nextProfile: SplitProfile,
      undoMsg: string,
    ): Promise<boolean> => {
      try {
        const next = await api.saveActiveProfile(nextProfile);
        setSnapshot(next);
        notifyWithUndo(undoMsg, async () => {
          await runSnapshotAction(
            () => api.saveActiveProfile(prevProfile),
            '已撤销',
          );
        });
        return true;
      } catch (err) {
        notify(formatError(err), true);
        return false;
      }
    },
    [notify, notifyWithUndo, runSnapshotAction],
  );

  const handleCreateBlank = useCallback(
    async (name = '自建配置', withStarter = true): Promise<boolean> => {
      return runSnapshotAction(
        () => api.createBlankProfile(name, withStarter),
        `已创建 ${name}`,
      );
    },
    [runSnapshotAction],
  );

  const handleImportYaml = useCallback(
    async (name: string, rawYaml: string): Promise<boolean> => {
      return runSnapshotAction(
        () => api.importYaml(name, rawYaml),
        `已导入 ${name}`,
      );
    },
    [runSnapshotAction],
  );

  const handleImportUrl = useCallback(
    async (url: string, name?: string): Promise<boolean> => {
      return runSnapshotAction(
        () => api.importUrl(url, name),
        '已拉取订阅配置',
      );
    },
    [runSnapshotAction],
  );

  const handleImportDemo = useCallback(async (): Promise<boolean> => {
    return runSnapshotAction(
      () => api.importYaml('示例配置', SAMPLE_CLASH_YAML),
      '已导入示例配置',
    );
  }, [runSnapshotAction]);

  const handleExportUris = useCallback(
    async (nodes: ProxyNode[]): Promise<string[]> => {
      try {
        return await api.exportNodesUris(nodes);
      } catch (err) {
        notify(formatError(err), true);
        return [];
      }
    },
    [notify],
  );

  const handleToggleSubServer = useCallback(
    async (running: boolean, port?: number): Promise<number | null> => {
      try {
        const next = await api.toggleSubServer(running, port);
        setSnapshot(next);
        return next.subPort || next.settings.subPort || 17890;
      } catch (err) {
        notify(formatError(err), true);
        return null;
      }
    },
    [notify],
  );

  useEffect(() => {
    try {
      localStorage.setItem(SPEEDTEST_MODE_KEY, speedtestMode);
    } catch {
      // Ignore storage errors
    }
  }, [speedtestMode]);

  useEffect(() => {
    try {
      localStorage.setItem(
        SPEEDTEST_SETTINGS_KEY,
        JSON.stringify(speedtestSettings),
      );
    } catch {
      // Ignore storage errors
    }
  }, [speedtestSettings]);

  const handleChangeSpeedtestSettings = useCallback(
    (patch: Partial<SpeedtestSettings>) => {
      setSpeedtestSettings((prev) => ({ ...prev, ...patch }));
    },
    [],
  );

  // Live streaming listener for speedtest-progress events
  useEffect(() => {
    let unlistenProgress: (() => void) | undefined;
    listen<SpeedtestProgressEvent>('speedtest-progress', (event) => {
      const ev = event.payload;
      const run = activeRunRef.current;
      if (!ev || !run || run.cancelled || ev.requestId !== run.requestId) {
        return;
      }

      const rawObj = ev as unknown as Record<string, unknown>;
      const rawSpeedMBps =
        typeof ev.speedMBps === 'number'
          ? ev.speedMBps
          : typeof rawObj.speedMbps === 'number'
            ? rawObj.speedMbps
            : null;
      const downMbps =
        typeof ev.downMbps === 'number'
          ? ev.downMbps
          : rawSpeedMBps !== null
            ? rawSpeedMBps * 8
            : null;
      const speedMBps =
        rawSpeedMBps !== null
          ? rawSpeedMBps
          : downMbps !== null
            ? downMbps / 8
            : null;
      const latencyMs =
        typeof ev.latencyMs === 'number' && ev.latencyMs >= 0
          ? ev.latencyMs
          : null;
      const egressIp =
        typeof ev.egressIp === 'string' && ev.egressIp.trim().length > 0
          ? ev.egressIp.trim()
          : null;
      const errText =
        typeof ev.error === 'string' && ev.error.trim().length > 0
          ? ev.error.trim()
          : null;
      const isDone = Boolean(ev.done || ev.phase === 'done');

      const buildNextState = (prev?: LatencyState): LatencyState => {
        if (!isDone) {
          return {
            testing: true,
            phase: ev.phase === 'speed' ? 'speed' : 'latency',
            latencyMs: latencyMs ?? prev?.latencyMs ?? null,
            speedMBps: speedMBps ?? prev?.speedMBps ?? null,
            downMbps: downMbps ?? prev?.downMbps ?? null,
            egressIp: egressIp ?? prev?.egressIp ?? null,
            error: null,
          };
        }
        const finalLatency = latencyMs ?? prev?.latencyMs ?? null;
        const finalSpeed = speedMBps ?? prev?.speedMBps ?? null;
        const finalDown = downMbps ?? prev?.downMbps ?? null;
        const finalEgress = egressIp ?? prev?.egressIp ?? null;
        return {
          testing: false,
          phase: 'done',
          latencyMs: finalLatency,
          speedMBps: finalSpeed,
          downMbps: finalDown,
          egressIp: finalEgress,
          error: errText ?? (finalLatency === null ? '超时' : null),
        };
      };

      const key = ev.id;
      if (isDone && run.targetKeys.has(key)) {
        run.doneKeys.add(key);
        const summary = { done: run.doneKeys.size, total: run.total };
        if (run.scope === 'active') {
          setLatencyProgress(summary);
        } else {
          setPoolProgress(summary);
        }
      }

      if (run.scope === 'active') {
        setLatencies((prev) => {
          const nextState = buildNextState(prev[key]);
          if (isDone) run.streamFinal.set(key, nextState);
          return { ...prev, [key]: nextState };
        });
      } else {
        setPoolLatencies((prev) => {
          const nextState = buildNextState(prev[key]);
          if (isDone) run.streamFinal.set(key, nextState);
          const next = { ...prev, [key]: nextState };
          const nodeId = run.keyToNodeId.get(key);
          if (nodeId) next[nodeId] = nextState;
          return next;
        });
      }
    })
      .then((fn) => {
        unlistenProgress = fn;
      })
      .catch(() => {
        // Ignore outside Tauri runtime
      });

    return () => {
      unlistenProgress?.();
    };
  }, []);

  const cancelPreviousRunState = useCallback(() => {
    const prevRun = activeRunRef.current;
    if (!prevRun) return;
    prevRun.cancelled = true;
    activeRunRef.current = null;
    const allKeys = [...prevRun.targetKeys, ...prevRun.auxKeys];
    if (prevRun.scope === 'active') {
      setTestingLatency(false);
      setLatencyProgress(null);
      setLatencies((prev) => settleCancelledMap(prev, allKeys));
    } else {
      setTestingPool(false);
      setPoolProgress(null);
      setPoolLatencies((prev) => settleCancelledMap(prev, allKeys));
    }
  }, []);

  const handleCancelSpeedtest = useCallback(async () => {
    const hadRun = activeRunRef.current !== null;
    cancelPreviousRunState();
    try {
      await api.cancelNodesSpeedtest();
    } catch {
      // Ignore benign cancellation errors
    }
    if (hadRun) {
      notify('已停止测速');
    }
  }, [cancelPreviousRunState, notify]);

  const handleTestNodes = useCallback(
    async (nodes: ProxyNode[], modeOverride?: SpeedtestMode) => {
      if (nodes.length === 0) return;
      cancelPreviousRunState();

      const mode = modeOverride ?? speedtestMode;
      const requestId = `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const targetKeys = new Set(nodes.map((n) => n.id));
      const auxKeys = new Set<string>();
      const keyToNodeId = new Map<string, string>();
      const keyToNodeName = new Map<string, string>();
      for (const n of nodes) {
        keyToNodeId.set(n.id, n.id);
        keyToNodeName.set(n.id, n.name);
      }

      const run: ActiveSpeedtestRun = {
        requestId,
        scope: 'active',
        total: nodes.length,
        targetKeys,
        auxKeys,
        doneKeys: new Set(),
        keyToNodeId,
        keyToNodeName,
        streamFinal: new Map(),
        cancelled: false,
      };
      activeRunRef.current = run;

      setTestingLatency(true);
      setLatencyProgress({ done: 0, total: nodes.length });
      setLatencies((prev) => {
        const next = { ...prev };
        for (const n of nodes) {
          next[n.id] = {
            testing: true,
            phase: 'latency',
          };
        }
        return next;
      });

      const concurrency =
        mode === 'full' ? 1 : mode === 'tcping' ? 24 : 20;

      try {
        const map = await api.runNodesSpeedtest({
          requestId,
          mode,
          nodes,
          contextProxies: snapshot?.activeProfile?.proxies ?? nodes,
          contextGroups: snapshot?.activeProfile?.proxyGroups ?? [],
          latencyUrl: speedtestSettings.latencyUrl,
          downloadUrl: speedtestSettings.downloadUrl,
          timeoutMs: speedtestSettings.timeoutMs,
          durationMs: speedtestSettings.durationMs,
          threads: speedtestSettings.threads,
          concurrency,
        });

        if (run.cancelled || activeRunRef.current?.requestId !== requestId) {
          return;
        }

        let okCount = 0;
        setLatencies((prev) => {
          const next = { ...prev };
          for (const n of nodes) {
            const st =
              map[n.id] ??
              run.streamFinal.get(n.id) ?? {
                testing: false,
                phase: 'done',
                latencyMs: null,
                error: '超时',
              };
            if (typeof st.latencyMs === 'number') okCount++;
            next[n.id] = st;
          }
          return next;
        });

        if (nodes.length > 1) {
          notify(`已连通 ${okCount}/${nodes.length}`);
        }
      } catch (err) {
        if (run.cancelled || activeRunRef.current?.requestId !== requestId) {
          return;
        }
        setLatencies((prev) => {
          const next = { ...prev };
          for (const n of nodes) {
            next[n.id] = {
              testing: false,
              phase: 'done',
              latencyMs: null,
              error: '失败',
            };
          }
          return next;
        });
        notify(formatError(err), true);
      } finally {
        if (activeRunRef.current?.requestId === requestId) {
          activeRunRef.current = null;
          setTestingLatency(false);
          setLatencyProgress(null);
        }
      }
    },
    [
      cancelPreviousRunState,
      notify,
      snapshot?.activeProfile?.proxies,
      snapshot?.activeProfile?.proxyGroups,
      speedtestMode,
      speedtestSettings,
    ],
  );

  const handleTestPoolNodes = useCallback(
    async (entries: GlobalPoolNode[], modeOverride?: SpeedtestMode) => {
      if (entries.length === 0) return;
      cancelPreviousRunState();

      const mode = modeOverride ?? speedtestMode;
      const requestId = `stp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const targetKeys = new Set(entries.map((e) => e.key));
      const auxKeys = new Set(entries.map((e) => e.node.id));
      const keyToNodeId = new Map<string, string>();
      const keyToNodeName = new Map<string, string>();
      for (const e of entries) {
        keyToNodeId.set(e.key, e.node.id);
        keyToNodeName.set(e.key, e.node.name);
      }

      const run: ActiveSpeedtestRun = {
        requestId,
        scope: 'pool',
        total: entries.length,
        targetKeys,
        auxKeys,
        doneKeys: new Set(),
        keyToNodeId,
        keyToNodeName,
        streamFinal: new Map(),
        cancelled: false,
      };
      activeRunRef.current = run;

      setTestingPool(true);
      setPoolProgress({ done: 0, total: entries.length });
      setPoolLatencies((prev) => {
        const next = { ...prev };
        for (const e of entries) {
          const pending: LatencyState = {
            testing: true,
            phase: 'latency',
          };
          next[e.key] = pending;
          next[e.node.id] = pending;
        }
        return next;
      });

      // Partition entries by originProfileId so cross-profile duplicate proxy names never collide
      const byOrigin = new Map<string, GlobalPoolNode[]>();
      for (const e of entries) {
        const list = byOrigin.get(e.originProfileId) ?? [];
        list.push(e);
        byOrigin.set(e.originProfileId, list);
      }
      const profileById = new Map(
        (snapshot?.allProfiles ?? []).map((p) => [p.meta.id, p] as const),
      );
      const concurrency =
        mode === 'full' ? 1 : mode === 'tcping' ? 24 : 20;

      try {
        let okCount = 0;

        for (const [originId, groupEntries] of byOrigin) {
          if (run.cancelled || activeRunRef.current?.requestId !== requestId) {
            return;
          }
          const originProfile = profileById.get(originId);
          const ctxProxies: ProxyNode[] =
            originProfile?.proxies ?? groupEntries.map((e) => e.node);
          const ctxGroups: ProxyGroupEntry[] = originProfile?.proxyGroups ?? [];
          const reqNodes: ProxyNode[] = groupEntries.map((e) => ({
            ...e.node,
            id: e.key,
          }));

          const map = await api.runNodesSpeedtest({
            requestId,
            mode,
            nodes: reqNodes,
            contextProxies: ctxProxies,
            contextGroups: ctxGroups,
            latencyUrl: speedtestSettings.latencyUrl,
            downloadUrl: speedtestSettings.downloadUrl,
            timeoutMs: speedtestSettings.timeoutMs,
            durationMs: speedtestSettings.durationMs,
            threads: speedtestSettings.threads,
            concurrency,
          });

          if (run.cancelled || activeRunRef.current?.requestId !== requestId) {
            return;
          }

          setPoolLatencies((prev) => {
            const next = { ...prev };
            for (const e of groupEntries) {
              const st =
                map[e.key] ??
                map[e.node.id] ??
                run.streamFinal.get(e.key) ?? {
                  testing: false,
                  phase: 'done',
                  latencyMs: null,
                  error: '超时',
                };
              if (typeof st.latencyMs === 'number') okCount++;
              next[e.key] = st;
              next[e.node.id] = st;
            }
            return next;
          });
        }

        if (entries.length > 1) {
          notify(`已连通 ${okCount}/${entries.length}`);
        }
      } catch (err) {
        if (run.cancelled || activeRunRef.current?.requestId !== requestId) {
          return;
        }
        setPoolLatencies((prev) => {
          const next = { ...prev };
          for (const e of entries) {
            if (prev[e.key] && !prev[e.key].testing) continue;
            const fail: LatencyState = {
              testing: false,
              phase: 'done',
              latencyMs: null,
              error: '失败',
            };
            next[e.key] = fail;
            next[e.node.id] = fail;
          }
          return next;
        });
        notify(formatError(err), true);
      } finally {
        if (activeRunRef.current?.requestId === requestId) {
          activeRunRef.current = null;
          setTestingPool(false);
          setPoolProgress(null);
        }
      }
    },
    [
      cancelPreviousRunState,
      notify,
      snapshot?.allProfiles,
      speedtestMode,
      speedtestSettings,
    ],
  );

  // Drag-and-drop YAML import
  useEffect(() => {
    const isFileDrag = (e: DragEvent): boolean =>
      Boolean(e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files'));

    const onDragOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      setFileDragActive(true);
    };

    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setFileDragActive(false);
    };

    const onDrop = async (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      setFileDragActive(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      for (const file of files) {
        if (/\.(ya?ml|txt|conf)$/i.test(file.name)) {
          const content = await file.text();
          const name = file.name.replace(/\.(ya?ml|txt|conf)$/i, '') || '导入配置';
          await handleImportYaml(name, content);
        }
      }
    };

    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleImportYaml]);

  if (loading || !snapshot) {
    return (
      <div className="h-screen w-screen flex items-center justify-center text-[#334B68] text-[14px] font-medium">
        加载中...
      </div>
    );
  }

  const active = snapshot.activeProfile;
  const subPort = snapshot.subPort || snapshot.settings.subPort || 17890;

  const navItems: Array<{
    key: AppModule;
    label: string;
    icon: LucideIcon;
    count?: number;
  }> = [
    {
      key: 'profiles',
      label: '配置',
      icon: FolderKanban,
      count: snapshot.profiles.length,
    },
    {
      key: 'nodes',
      label: '节点',
      icon: Globe,
      count: active?.proxies.length,
    },
    {
      key: 'groups',
      label: '策略组',
      icon: GitFork,
      count: active?.proxyGroups.length,
    },
    {
      key: 'rules',
      label: '规则',
      icon: ListFilter,
      count: active?.rules.length,
    },
    {
      key: 'export',
      label: '导出',
      icon: Share2,
    },
    {
      key: 'sync',
      label: '多端同步',
      icon: RefreshCw,
    },
  ];

  return (
    <div className="h-screen w-screen flex flex-col text-[#0B192E] overflow-hidden relative">
      {/* TopBar (56px) */}
      <header className="h-14 shrink-0 px-5 cb-glass-topbar flex items-center justify-between gap-4 select-none z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <PixelChickLogo />
          <span className="text-[18px] font-bold text-[#0B192E] tracking-tight">
            ConfigBox
          </span>
          {active && (
            <button
              type="button"
              onClick={() => setActiveTab('profiles')}
              className="ml-1 max-w-[240px] truncate px-3 py-1 rounded-full cb-btn-glass text-[13px] font-semibold text-[#0B192E]"
            >
              {active.meta.name}
            </button>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('export')}
            className={`h-8 px-3 rounded-full border font-mono text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
              snapshot.subServerRunning
                ? 'bg-[#00823B]/12 border-[#00823B]/35 text-[#00823B]'
                : 'cb-btn-glass text-[#334B68] hover:text-[#0B192E]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                snapshot.subServerRunning ? 'bg-[#00823B]' : 'bg-[#6E84A6]'
              }`}
            />
            <span>SUB :{subPort}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              api.openDataDir().catch((err) => notify(formatError(err), true));
            }}
            className="h-8 px-3 rounded-xl cb-btn-glass text-[#0B192E] text-[13px] font-medium inline-flex items-center gap-1.5"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[#0062CC]" />
            <span>BoxConfig</span>
          </button>
        </div>
      </header>

      {/* Main Layout Below TopBar */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Navigation Rail (180px) */}
        <aside className="w-[180px] shrink-0 cb-glass-sidebar px-3 py-4 flex flex-col gap-1.5 select-none">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isSelected = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`w-full h-10 px-3.5 rounded-xl flex items-center justify-between text-[14px] transition-all ${
                  isSelected
                    ? 'cb-glass-nav-active text-[#0062CC] font-semibold'
                    : 'text-[#334B68] hover:text-[#0B192E] hover:bg-white/50 font-medium border border-transparent'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <Icon
                    className={`w-4 h-4 ${
                      isSelected ? 'text-[#007AFF]' : 'text-[#334B68]'
                    }`}
                  />
                  <span>{item.label}</span>
                </span>
                {typeof item.count === 'number' && (
                  <span
                    className={`font-mono text-[12px] font-semibold tabular-nums ${
                      isSelected ? 'text-[#0062CC]' : 'text-[#334B68]/85'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </aside>

        {/* Right Scrollable Workspace */}
        <main className="flex-1 min-w-0 overflow-y-auto bg-transparent">
          <div className="max-w-4xl mx-auto p-6">
            {activeTab === 'profiles' && (
              <ProfilesTab
                snapshot={snapshot}
                poolLatencies={poolLatencies}
                onSelectProfile={handleSelectProfile}
                onCreateBlankProfile={handleCreateBlank}
                onImportYaml={handleImportYaml}
                onImportUrl={handleImportUrl}
                onImportDemo={handleImportDemo}
                onRenameProfile={(profileId, newName) =>
                  runSnapshotAction(() => api.renameProfile(profileId, newName))
                }
                onDeleteProfile={(profileId) =>
                  runSnapshotAction(() => api.deleteProfile(profileId), '已删除配置')
                }
                onRefreshSubscription={(profileId) =>
                  runSnapshotAction(
                    () => api.refreshProfileSubscription(profileId),
                    '已更新订阅节点',
                  )
                }
                onSyncFromPool={(profileId) =>
                  runSnapshotAction(
                    () => api.syncProfileFromPool(profileId),
                    '已同步节点池',
                  )
                }
                onComposeProfile={(params) =>
                  runSnapshotAction(
                    () => api.composeProfile(params),
                    `已生成 ${params.name}`,
                  )
                }
                onSaveProfile={handleSaveProfile}
                onNotify={notify}
              />
            )}

            {activeTab === 'nodes' && (
              <NodesTab
                snapshot={snapshot}
                latencies={latencies}
                testingLatency={testingLatency}
                latencyProgress={latencyProgress}
                poolLatencies={poolLatencies}
                testingPool={testingPool}
                poolProgress={poolProgress}
                speedtestMode={speedtestMode}
                speedtestSettings={speedtestSettings}
                onChangeSpeedtestMode={setSpeedtestMode}
                onChangeSpeedtestSettings={handleChangeSpeedtestSettings}
                onCancelSpeedtest={handleCancelSpeedtest}
                onSaveProfile={handleSaveProfile}
                onSaveProfileWithUndo={handleSaveProfileWithUndo}
                onCreateBlankProfile={handleCreateBlank}
                onTestNodes={handleTestNodes}
                onTestPoolNodes={handleTestPoolNodes}
                onResolveDomain={(domain) => api.resolveDomainIps(domain)}
                onConvertDomainToIp={(nodeIds, chosenIp) =>
                  runSnapshotAction(
                    () => api.convertNodesDomainToIp(nodeIds, chosenIp),
                    '已转换真实 IP',
                  )
                }
                onRestoreDomain={(nodeIds) =>
                  runSnapshotAction(
                    () => api.restoreNodesDomain(nodeIds),
                    '已恢复原域名',
                  )
                }
                onTransferNodes={(nodeIds, targetProfileId, moveNodes, targetGroups) =>
                  runSnapshotAction(
                    () =>
                      api.transferNodes(
                        nodeIds,
                        targetProfileId,
                        moveNodes,
                        targetGroups,
                      ),
                    `已${moveNodes ? '移动' : '复制'} ${nodeIds.length} 个节点`,
                  )
                }
                onAddFromPool={(poolKeys, targetProfileId, targetGroups) =>
                  runSnapshotAction(
                    () =>
                      api.addNodesFromPool(
                        poolKeys,
                        targetProfileId,
                        targetGroups,
                      ),
                    `已加入 ${poolKeys.length} 个节点`,
                  )
                }
                onParseRawYaml={(rawYaml) => api.parseRawNodeYaml(rawYaml)}
                onPatchNodeRawYaml={(node, name, server, port, udp, dialerProxy) =>
                  api.patchNodeRawYaml(node, name, server, port, udp, dialerProxy)
                }
                onExportUris={handleExportUris}
                onUpsertSub={(sub: NodeSubscription, fetchNow = true) =>
                  runSnapshotAction(
                    () => api.upsertNodeSubscription(sub, fetchNow),
                    '已保存节点订阅',
                  )
                }
                onRefreshSub={(subId) =>
                  runSnapshotAction(
                    () => api.refreshNodeSubscription(subId),
                    '已更新节点订阅',
                  )
                }
                onRefreshAllSubs={() =>
                  runSnapshotAction(
                    () => api.refreshAllNodeSubscriptions(),
                    '已更新全部节点订阅',
                  )
                }
                onDeleteSub={(subId, removeNodes) =>
                  runSnapshotAction(
                    () => api.deleteNodeSubscription(subId, removeNodes),
                    '已删除节点订阅',
                  )
                }
                onNotify={notify}
              />
            )}

            {activeTab === 'groups' && (
              <GroupsTab
                snapshot={snapshot}
                onSaveProfile={handleSaveProfile}
                onSaveProfileWithUndo={handleSaveProfileWithUndo}
                onCreateBlankProfile={handleCreateBlank}
                onMixinGroups={(donorProfileId, groupNames, populateNodes) =>
                  runSnapshotAction(
                    () =>
                      api.mixinFromDonor({
                        donorProfileId,
                        groupNames,
                        ruleIds: [],
                        populateNodes,
                      }),
                    '已混入策略组',
                  )
                }
                onNotify={notify}
              />
            )}

            {activeTab === 'rules' && (
              <RulesTab
                snapshot={snapshot}
                onSaveProfile={handleSaveProfile}
                onSaveProfileWithUndo={handleSaveProfileWithUndo}
                onCreateBlankProfile={handleCreateBlank}
                onMixinRules={(donorProfileId, ruleIds) =>
                  runSnapshotAction(
                    () =>
                      api.mixinFromDonor({
                        donorProfileId,
                        groupNames: [],
                        ruleIds,
                        populateNodes: false,
                      }),
                    '已混入规则',
                  )
                }
                onNotify={notify}
              />
            )}

            {activeTab === 'export' && (
              <ExportTab
                snapshot={snapshot}
                onToggleSubServer={handleToggleSubServer}
                onOpenClashImport={(subUrl) => api.openClashImport(subUrl)}
                onCreateBlankProfile={handleCreateBlank}
                onNotify={notify}
              />
            )}

            {activeTab === 'sync' && (
              <SyncTab
                snapshot={snapshot}
                onSnapshotUpdated={setSnapshot}
                onNotify={notify}
              />
            )}
          </div>
        </main>
      </div>

      {/* File Drop Overlay */}
      {fileDragActive && (
        <div className="fixed inset-0 z-40 bg-[#007AFF]/12 backdrop-blur-sm border-2 border-dashed border-[#007AFF] m-3 rounded-2xl flex items-center justify-center pointer-events-none">
          <div className="px-5 py-3 rounded-2xl cb-glass-card text-[14px] font-semibold text-[#0062CC]">
            松开以导入 YAML 配置
          </div>
        </div>
      )}

      {/* Bottom-Right Toast */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-2xl cb-glass-card text-[13px] font-semibold transition-all inline-flex items-center gap-3 ${
            toast.isError
              ? 'border-[#D70015]/45 text-[#D70015]'
              : 'text-[#0B192E]'
          }`}
        >
          <span>{toast.text}</span>
          {toast.undoFn && (
            <button
              type="button"
              onClick={() => {
                const fn = toast.undoFn;
                setToast(null);
                if (fn) void fn();
              }}
              className="px-2.5 py-0.5 rounded-lg bg-[#007AFF]/12 hover:bg-[#007AFF]/20 text-[#0062CC] text-[12px] font-semibold transition-colors"
            >
              撤销
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
