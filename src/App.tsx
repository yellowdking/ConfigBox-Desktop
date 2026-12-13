import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  FileCode2,
  FolderOpen,
  Globe,
  Layers,
  ListFilter,
  RefreshCw,
  Share2,
  type LucideIcon,
} from 'lucide-react';
import { api, formatError } from './api';
import type {
  AppModule,
  ConfigTemplate,
  LatencyState,
  ProxyGroupEntry,
  ProxyNode,
  SpeedtestMode,
  SpeedtestProgressEvent,
  SpeedtestProgressSummary,
  SpeedtestSettings,
  WorkspaceSnapshot,
} from './types';
import { ModalShell } from './components/common/ModalShell';
import { OutputsView } from './components/outputs/OutputsView';
import { GroupPoolView } from './components/groups/GroupPoolView';
import { NodesView } from './components/nodes/NodesView';
import { RulesView } from './components/rules/RulesView';
import { SyncTab } from './components/SyncTab';

const IceJadeLogo: React.FC = () => (
  <svg
    viewBox="0 0 28 28"
    className="w-[26px] h-[26px] shrink-0"
    aria-hidden="true"
  >
    <polygon
      points="14,2 25,8.2 14,14.4 3,8.2"
      fill="#E4F3F0"
      stroke="#0F766E"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <polygon
      points="3,8.2 14,14.4 14,26 3,19.8"
      fill="#B2DCD5"
      stroke="#0F766E"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
    <polygon
      points="25,8.2 14,14.4 14,26 25,19.8"
      fill="#0F766E"
      stroke="#0B5E58"
      strokeWidth="1.2"
      strokeLinejoin="round"
    />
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
  total: number;
  targetKeys: Set<string>;
  doneKeys: Set<string>;
  streamFinal: Map<string, LatencyState>;
  cancelled: boolean;
}

export function App() {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<AppModule>('outputs');
  const [rulesTemplateId, setRulesTemplateId] = useState('');

  const [latencies, setLatencies] = useState<Record<string, LatencyState>>({});
  const [testingLatency, setTestingLatency] = useState(false);
  const [latencyProgress, setLatencyProgress] =
    useState<SpeedtestProgressSummary | null>(null);

  const [speedtestMode, setSpeedtestMode] = useState<SpeedtestMode>(
    loadInitialSpeedtestMode,
  );
  const [speedtestSettings, setSpeedtestSettings] = useState<SpeedtestSettings>(
    loadInitialSpeedtestSettings,
  );

  const activeRunRef = useRef<ActiveSpeedtestRun | null>(null);
  const [fileDragActive, setFileDragActive] = useState(false);
  const [droppedFile, setDroppedFile] = useState<{
    name: string;
    content: string;
  } | null>(null);
  const [importingDrop, setImportingDrop] = useState(false);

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

  // Keep rulesTemplateId synced with active output's template when empty or deleted
  useEffect(() => {
    if (!snapshot || snapshot.templates.length === 0) return;
    if (
      rulesTemplateId &&
      snapshot.templates.some((t) => t.id === rulesTemplateId)
    ) {
      return;
    }
    const activeOut = snapshot.outputs.find(
      (o) => o.id === snapshot.activeOutputId,
    );
    const preferredId =
      activeOut &&
      snapshot.templates.some((t) => t.id === activeOut.templateId)
        ? activeOut.templateId
        : snapshot.templates[0].id;
    setRulesTemplateId(preferredId);
  }, [snapshot, rulesTemplateId]);

  const runSnapshotAction = useCallback(
    async (
      fn: () => Promise<WorkspaceSnapshot>,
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

  const handleSaveTemplateWithUndo = useCallback(
    async (
      prevTpl: ConfigTemplate,
      nextTpl: ConfigTemplate,
      undoMsg: string,
    ): Promise<boolean> => {
      try {
        const next = await api.saveTemplate(nextTpl);
        setSnapshot(next);
        notifyWithUndo(undoMsg, async () => {
          await runSnapshotAction(() => api.saveTemplate(prevTpl), '已撤销');
        });
        return true;
      } catch (err) {
        notify(formatError(err), true);
        return false;
      }
    },
    [notify, notifyWithUndo, runSnapshotAction],
  );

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
        return {
          testing: false,
          phase: 'done',
          latencyMs: finalLatency,
          speedMBps: speedMBps ?? prev?.speedMBps ?? null,
          downMbps: downMbps ?? prev?.downMbps ?? null,
          egressIp: egressIp ?? prev?.egressIp ?? null,
          error: errText ?? (finalLatency === null ? '超时' : null),
        };
      };

      const key = ev.id;
      if (isDone && run.targetKeys.has(key)) {
        run.doneKeys.add(key);
        setLatencyProgress({ done: run.doneKeys.size, total: run.total });
      }

      setLatencies((prev) => {
        const nextState = buildNextState(prev[key]);
        if (isDone) run.streamFinal.set(key, nextState);
        return { ...prev, [key]: nextState };
      });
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
    setTestingLatency(false);
    setLatencyProgress(null);
    setLatencies((prev) => settleCancelledMap(prev, prevRun.targetKeys));
  }, []);

  const handleCancelSpeedtest = useCallback(async () => {
    const hadRun = activeRunRef.current !== null;
    cancelPreviousRunState();
    try {
      await api.cancelNodesSpeedtest();
    } catch {
      // Ignore cancellation errors
    }
    if (hadRun) notify('已停止测速');
  }, [cancelPreviousRunState, notify]);

  const activeOutput = useMemo(
    () =>
      snapshot?.outputs.find((o) => o.id === snapshot.activeOutputId) ??
      snapshot?.outputs[0],
    [snapshot],
  );

  const activeOutputTemplate = useMemo(
    () =>
      snapshot?.templates.find((t) => t.id === activeOutput?.templateId) ??
      snapshot?.templates[0],
    [snapshot, activeOutput],
  );

  const handleTestNodes = useCallback(
    async (nodes: ProxyNode[], modeOverride?: SpeedtestMode) => {
      if (nodes.length === 0) return;
      cancelPreviousRunState();

      const mode = modeOverride ?? speedtestMode;
      const requestId = `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const targetKeys = new Set(nodes.map((n) => n.id));

      const run: ActiveSpeedtestRun = {
        requestId,
        total: nodes.length,
        targetKeys,
        doneKeys: new Set(),
        streamFinal: new Map(),
        cancelled: false,
      };
      activeRunRef.current = run;

      setTestingLatency(true);
      setLatencyProgress({ done: 0, total: nodes.length });
      setLatencies((prev) => {
        const next = { ...prev };
        for (const n of nodes) {
          next[n.id] = { testing: true, phase: 'latency' };
        }
        return next;
      });

      const concurrency =
        mode === 'full' ? 1 : mode === 'tcping' ? 24 : 20;
      const contextGroups: ProxyGroupEntry[] =
        activeOutput?.groupMode === 'board'
          ? activeOutput.customGroups
          : activeOutputTemplate?.proxyGroups ?? [];

      try {
        const map = await api.runNodesSpeedtest({
          requestId,
          mode,
          nodes,
          contextProxies: snapshot?.nodes ?? nodes,
          contextGroups,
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
      activeOutput,
      activeOutputTemplate,
      cancelPreviousRunState,
      notify,
      snapshot?.nodes,
      speedtestMode,
      speedtestSettings,
    ],
  );

  // Global drag-and-drop YAML import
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
      const target = files.find((f) => /\.(ya?ml|txt|conf)$/i.test(f.name));
      if (!target) return;
      const content = await target.text();
      const name = target.name.replace(/\.(ya?ml|txt|conf)$/i, '') || '导入配置';
      setDroppedFile({ name, content });
    };

    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  if (loading || !snapshot) {
    return (
      <div className="h-screen w-screen flex items-center justify-center text-[#4C6467] text-[13.5px] font-medium">
        加载中...
      </div>
    );
  }

  const subPort = snapshot.subPort || snapshot.settings.subPort || 17890;
  const rulesTemplate =
    snapshot.templates.find((t) => t.id === rulesTemplateId) ??
    snapshot.templates[0];

  const totalGroupsCount = useMemo(
    () => snapshot.templates.reduce((acc, t) => acc + t.proxyGroups.length, 0),
    [snapshot.templates],
  );

  const navItems: Array<{
    key: AppModule;
    label: string;
    icon: LucideIcon;
    count?: number;
  }> = [
    {
      key: 'outputs',
      label: '配置',
      icon: Share2,
      count: snapshot.outputs.length,
    },
    {
      key: 'groups',
      label: '策略组池',
      icon: Layers,
      count: totalGroupsCount,
    },
    {
      key: 'nodes',
      label: '节点池',
      icon: Globe,
      count: snapshot.nodes.length,
    },
    {
      key: 'rules',
      label: '规则',
      icon: ListFilter,
      count: rulesTemplate?.rules.length,
    },
    {
      key: 'sync',
      label: '多端同步',
      icon: RefreshCw,
    },
  ];

  return (
    <div className="h-screen w-screen flex flex-col text-[#132628] overflow-hidden relative">
      {/* TopBar (52px) */}
      <header className="h-[52px] shrink-0 px-4 cb-topbar flex items-center justify-between gap-4 select-none z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <IceJadeLogo />
          <span className="text-[16.5px] font-bold text-[#132628] tracking-tight">
            ConfigBox
          </span>
          {snapshot.outputs.length > 0 && (
            <select
              value={snapshot.activeOutputId}
              onChange={(e) =>
                void runSnapshotAction(() => api.selectOutput(e.target.value))
              }
              className="ml-1 cb-input h-8 px-2.5 text-[12.5px] font-medium max-w-[240px]"
            >
              {snapshot.outputs.map((out) => (
                <option key={out.id} value={out.id}>
                  {out.name} ({snapshot.compiledNodeCounts[out.id] ?? 0})
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('outputs')}
            className={`h-8 px-3 rounded-lg border font-mono text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
              snapshot.subServerRunning
                ? 'cb-badge-emerald'
                : 'cb-btn-secondary text-[#4C6467]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                snapshot.subServerRunning ? 'bg-[#14724B]' : 'bg-[#7F979A]'
              }`}
            />
            <span>SUB :{subPort}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              api.openDataDir().catch((err) => notify(formatError(err), true));
            }}
            className="h-8 px-3 cb-btn-secondary text-[#132628] text-[12.5px] font-medium inline-flex items-center gap-1.5"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[#0F766E]" />
            <span>BoxConfig</span>
          </button>
        </div>
      </header>

      {/* Main Layout Below TopBar */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Navigation Rail (168px) */}
        <aside className="w-[168px] shrink-0 cb-sidebar px-2.5 py-3 flex flex-col gap-1 select-none">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isSelected = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`w-full h-9 px-3 rounded-lg flex items-center justify-between text-[13.5px] transition-colors ${
                  isSelected
                    ? 'cb-nav-active'
                    : 'text-[#4C6467] hover:text-[#132628] hover:bg-[#EDF4F3]/75 font-medium border border-transparent'
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <Icon
                    className={`w-4 h-4 ${
                      isSelected ? 'text-[#0F766E]' : 'text-[#7F979A]'
                    }`}
                  />
                  <span>{item.label}</span>
                </span>
                {typeof item.count === 'number' && (
                  <span
                    className={`font-mono text-[11.5px] font-semibold tabular-nums ${
                      isSelected ? 'text-[#0D615A]' : 'text-[#7F979A]'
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
          <div className="max-w-[1440px] mx-auto px-5 py-4">
            {activeTab === 'outputs' && (
              <OutputsView
                snapshot={snapshot}
                latencies={latencies}
                onSelectOutput={(outputId) =>
                  runSnapshotAction(() => api.selectOutput(outputId))
                }
                onCreateOutput={(output) =>
                  runSnapshotAction(
                    () => api.createOutput(output),
                    `已创建 ${output.name}`,
                  )
                }
                onUpdateOutput={(output) =>
                  runSnapshotAction(() => api.updateOutput(output))
                }
                onDeleteOutput={(outputId) =>
                  runSnapshotAction(
                    () => api.deleteOutput(outputId),
                    '已删除订阅',
                  )
                }
                onImportFullClashUrl={(
                  url,
                  name,
                  alsoCreateTemplate,
                  alsoCreateOutput,
                ) =>
                  runSnapshotAction(
                    () =>
                      api.importFullClashUrl(
                        url,
                        name,
                        alsoCreateTemplate,
                        alsoCreateOutput,
                      ),
                    '已导入订阅',
                  )
                }
                onImportTemplateYaml={(
                  name,
                  rawYaml,
                  alsoImportNodes,
                  nodeTag,
                ) =>
                  runSnapshotAction(
                    () =>
                      api.importTemplateYaml(
                        name,
                        rawYaml,
                        alsoImportNodes,
                        nodeTag,
                      ),
                    `已导入 ${name}`,
                  )
                }
                onToggleSubServer={handleToggleSubServer}
                onOpenClashImport={(subUrl) =>
                  api.openClashImport(subUrl).catch((err) => notify(formatError(err), true))
                }
                onNotify={notify}
              />
            )}

            {activeTab === 'nodes' && (
              <NodesView
                snapshot={snapshot}
                latencies={latencies}
                testingLatency={testingLatency}
                latencyProgress={latencyProgress}
                speedtestMode={speedtestMode}
                speedtestSettings={speedtestSettings}
                onChangeSpeedtestMode={setSpeedtestMode}
                onChangeSpeedtestSettings={handleChangeSpeedtestSettings}
                onCancelSpeedtest={handleCancelSpeedtest}
                onTestNodes={handleTestNodes}
                onImportNodesRaw={(rawText, tags) =>
                  runSnapshotAction(
                    () => api.importNodesRaw(rawText, tags),
                    '已导入节点',
                  )
                }
                onUpdateNode={(node) =>
                  runSnapshotAction(
                    () => api.updateGlobalNode(node),
                    '节点已更新',
                  )
                }
                onRenameNode={(nodeId, newName) =>
                  runSnapshotAction(() => api.renameGlobalNode(nodeId, newName))
                }
                onDeleteNodes={(nodeIds) =>
                  runSnapshotAction(
                    () => api.deleteGlobalNodes(nodeIds),
                    `已删除 ${nodeIds.length} 个节点`,
                  )
                }
                onReorderNodes={(orderedIds) =>
                  runSnapshotAction(() => api.reorderGlobalNodes(orderedIds))
                }
                onReorderNodesByTags={(tagOrder) =>
                  runSnapshotAction(() => api.reorderNodesByTags(tagOrder))
                }
                onBatchTagNodes={(nodeIds, tags, mode) =>
                  runSnapshotAction(
                    () => api.batchTagNodes(nodeIds, tags, mode),
                    '已更新标签',
                  )
                }
                onBatchRenameNodes={(
                  nodeIds,
                  prefix,
                  findText,
                  replaceText,
                ) =>
                  runSnapshotAction(
                    () =>
                      api.batchRenameNodes(
                        nodeIds,
                        prefix,
                        findText,
                        replaceText,
                      ),
                    '已批量重命名',
                  )
                }
                onBatchBindRelay={(nodeIds, entryProxy) =>
                  runSnapshotAction(
                    () => api.batchBindRelay(nodeIds, entryProxy),
                    entryProxy ? `已绑定前置: ${entryProxy}` : '已解绑前置',
                  )
                }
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
                onExportUris={handleExportUris}
                onUpsertExternalSub={(sub, fetchNow = true) =>
                  runSnapshotAction(
                    () => api.upsertExternalSubscription(sub, fetchNow),
                    '已保存外部订阅',
                  )
                }
                onRefreshExternalSub={(subId) =>
                  runSnapshotAction(
                    () => api.refreshExternalSubscription(subId),
                    '已更新节点',
                  )
                }
                onRefreshAllExternalSubs={() =>
                  runSnapshotAction(
                    () => api.refreshAllExternalSubscriptions(),
                    '已更新全部订阅',
                  )
                }
                onDeleteExternalSub={(subId, removeNodes) =>
                  runSnapshotAction(
                    () => api.deleteExternalSubscription(subId, removeNodes),
                    '已删除外部订阅',
                  )
                }
                onNotify={notify}
              />
            )}

            {activeTab === 'groups' && (
              <GroupPoolView
                snapshot={snapshot}
                onSaveTemplate={(tpl) =>
                  runSnapshotAction(() => api.saveTemplate(tpl))
                }
                onDeleteTemplate={(templateId) =>
                  runSnapshotAction(
                    () => api.deleteTemplate(templateId),
                    '已删除来源',
                  )
                }
                onCreateFromPreset={(presetId, name) =>
                  runSnapshotAction(
                    () => api.createTemplateFromPreset(presetId, name),
                    `已导入预设 ${name || ''}`,
                  )
                }
                onImportFullClashUrl={(
                  url,
                  name,
                  alsoCreateTemplate,
                  alsoCreateOutput,
                ) =>
                  runSnapshotAction(
                    () =>
                      api.importFullClashUrl(
                        url,
                        name,
                        alsoCreateTemplate,
                        alsoCreateOutput,
                      ),
                    '已导入配置',
                  )
                }
                onImportTemplateYaml={(
                  name,
                  rawYaml,
                  alsoImportNodes,
                  nodeTag,
                ) =>
                  runSnapshotAction(
                    () =>
                      api.importTemplateYaml(
                        name,
                        rawYaml,
                        alsoImportNodes,
                        nodeTag,
                      ),
                    `已导入 ${name}`,
                  )
                }
                onOpenRulesForTemplate={(templateId) => {
                  setRulesTemplateId(templateId);
                  setActiveTab('rules');
                }}
                onNotify={notify}
              />
            )}

            {activeTab === 'rules' && (
              <RulesView
                snapshot={snapshot}
                selectedTemplateId={rulesTemplateId}
                onSelectTemplateId={setRulesTemplateId}
                onSaveTemplate={(tpl) =>
                  runSnapshotAction(() => api.saveTemplate(tpl))
                }
                onSaveTemplateWithUndo={handleSaveTemplateWithUndo}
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
        <div className="fixed inset-0 z-40 bg-[#0F766E]/10 backdrop-blur-[2px] border-2 border-dashed border-[#0F766E] m-3 rounded-2xl flex items-center justify-center pointer-events-none">
          <div className="px-5 py-3 rounded-xl cb-card text-[14px] font-semibold text-[#0D615A]">
            松开导入配置或节点
          </div>
        </div>
      )}

      {/* Dropped YAML File Import Choice Modal */}
      {droppedFile && (
        <ModalShell
          title={droppedFile.name}
          onClose={() => {
            if (!importingDrop) setDroppedFile(null);
          }}
          disabled={importingDrop}
          maxWidthClass="max-w-sm"
          footer={
            <button
              type="button"
              disabled={importingDrop}
              onClick={() => setDroppedFile(null)}
              className="h-8 px-3.5 cb-btn-secondary text-[13px] font-medium"
            >
              取消
            </button>
          }
        >
          <div className="space-y-2.5">
            <button
              type="button"
              disabled={importingDrop}
              onClick={async () => {
                setImportingDrop(true);
                try {
                  const ok = await runSnapshotAction(
                    () =>
                      api.importTemplateYaml(
                        droppedFile.name,
                        droppedFile.content,
                        true,
                        droppedFile.name,
                      ),
                    `已导入模板与节点 ${droppedFile.name}`,
                  );
                  if (ok) setDroppedFile(null);
                } finally {
                  setImportingDrop(false);
                }
              }}
              className="w-full h-10 cb-btn-primary text-[13px] font-medium inline-flex items-center justify-center gap-2"
            >
              <FileCode2 className="w-4 h-4" />
              <span>作为模板并提取节点</span>
            </button>

            <button
              type="button"
              disabled={importingDrop}
              onClick={async () => {
                setImportingDrop(true);
                try {
                  const ok = await runSnapshotAction(
                    () =>
                      api.importNodesRaw(droppedFile.content, [
                        droppedFile.name,
                      ]),
                    `已提取节点 (${droppedFile.name})`,
                  );
                  if (ok) setDroppedFile(null);
                } finally {
                  setImportingDrop(false);
                }
              }}
              className="w-full h-10 cb-btn-secondary text-[13px] font-medium inline-flex items-center justify-center gap-2"
            >
              <Globe className="w-4 h-4 text-[#0F766E]" />
              <span>仅提取节点</span>
            </button>
          </div>
        </ModalShell>
      )}

      {/* Bottom-Right Toast */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl cb-card text-[13px] font-semibold transition-all inline-flex items-center gap-3 shadow-lg ${
            toast.isError
              ? 'border-[#F3CDCF] bg-[#FDEFEF] text-[#B83742]'
              : 'border-[#B2DCD5] text-[#132628]'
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
              className="px-2.5 py-0.5 rounded-lg cb-badge-jade text-[12px] font-semibold transition-colors"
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
