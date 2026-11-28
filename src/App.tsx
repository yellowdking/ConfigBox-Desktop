import React, { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { GitMerge, Globe, ListFilter, Settings } from 'lucide-react';
import { api, formatError } from './api';
import type {
  DesktopSettings,
  GlobalPoolNode,
  LatencyState,
  NodeSubscription,
  PoolSnapshot,
  ProfileMeta,
  ProfileTab,
  ProxyNode,
  SplitProfile,
  WorkspaceSection,
} from './types';
import { TopBar } from './components/TopBar';
import { LeftSidebar } from './components/LeftSidebar';
import { YamlDiffPane } from './components/YamlDiffPane';
import { ComposerView } from './components/ComposerView';
import { SubsView } from './components/SubsView';
import {
  CommandPalette,
  ExportMenuPopover,
  QrSharePopover,
} from './components/PopoverMenus';
import { NodesTableView } from './components/views/NodesTableView';
import { GlobalPoolView } from './components/views/GlobalPoolView';
import { GroupsShuttleView } from './components/views/GroupsShuttleView';
import { RulesTableView } from './components/views/RulesTableView';
import { BaseSettingsView } from './components/views/BaseSettingsView';

function isEditableTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return el.isContentEditable;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function App() {
  const [snapshot, setSnapshot] = useState<PoolSnapshot | null>(null);
  const [isPortable, setIsPortable] = useState(false);
  const [loading, setLoading] = useState(true);

  const [section, setSection] = useState<WorkspaceSection>('profile');
  const [profileTab, setProfileTab] = useState<ProfileTab>('nodes');
  const [leftOpen, setLeftOpen] = useState(true);
  const [yamlOpen, setYamlOpen] = useState(true);

  const [reloadingMihomo, setReloadingMihomo] = useState(false);
  const [latencies, setLatencies] = useState<Record<string, LatencyState>>({});
  const [testingLatency, setTestingLatency] = useState(false);
  const [poolLatencies, setPoolLatencies] = useState<Record<string, LatencyState>>({});
  const [testingPool, setTestingPool] = useState(false);

  const [qrOpen, setQrOpen] = useState(false);
  const [exportAnchor, setExportAnchor] = useState<DOMRect | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [composerBaseId, setComposerBaseId] = useState<string | null>(null);
  const [pendingUrlImport, setPendingUrlImport] = useState<string | null>(null);
  const [fileDragActive, setFileDragActive] = useState(false);

  const [toast, setToast] = useState<{
    id: number;
    text: string;
    isError?: boolean;
  } | null>(null);

  const notify = useCallback((text: string, isError = false) => {
    const id = Date.now();
    setToast({ id, text, isError });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      setToast((cur) => (cur?.id === toast.id ? null : cur));
    }, 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Sync light / dark class on <html>
  useEffect(() => {
    const isDark = snapshot?.settings.theme === 'dark';
    document.documentElement.classList.toggle('dark', Boolean(isDark));
  }, [snapshot?.settings.theme]);

  // Initial load + listen to native tray refresh events
  const refreshSnapshot = useCallback(async () => {
    try {
      const [snap, portable] = await Promise.all([
        api.getSnapshot(),
        api.isPortableMode().catch(() => false),
      ]);
      setSnapshot(snap);
      setIsPortable(portable);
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
        // Ignore when running outside Tauri webview
      });

    return () => {
      unlistenFn?.();
    };
  }, [refreshSnapshot]);

  // Core handlers
  const runSnapshotAction = useCallback(
    async (fn: () => Promise<PoolSnapshot>, successMsg?: string) => {
      try {
        const next = await fn();
        setSnapshot(next);
        if (successMsg) notify(successMsg);
      } catch (err) {
        notify(formatError(err), true);
      }
    },
    [notify],
  );

  const handleSelectProfile = useCallback(
    async (profileId: string) => {
      await runSnapshotAction(() => api.selectProfile(profileId));
    },
    [runSnapshotAction],
  );

  const handleSaveProfile = useCallback(
    async (profile: SplitProfile, desc?: string) => {
      await runSnapshotAction(() => api.saveActiveProfile(profile, desc));
    },
    [runSnapshotAction],
  );

  const handleUndo = useCallback(async () => {
    if (!snapshot?.canUndo) return;
    await runSnapshotAction(() => api.undoAction(), '已撤销');
  }, [snapshot?.canUndo, runSnapshotAction]);

  const handleRedo = useCallback(async () => {
    if (!snapshot?.canRedo) return;
    await runSnapshotAction(() => api.redoAction(), '已重做');
  }, [snapshot?.canRedo, runSnapshotAction]);

  const handleReloadMihomo = useCallback(async () => {
    if (reloadingMihomo) return;
    setReloadingMihomo(true);
    try {
      const ms = await api.reloadMihomoConfig();
      notify(ms > 0 ? `已热重载 ${ms}ms` : '已热重载');
    } catch (err) {
      notify(formatError(err), true);
    } finally {
      setReloadingMihomo(false);
    }
  }, [reloadingMihomo, notify]);

  const handleSmartPaste = useCallback(
    async (text: string) => {
      try {
        const res = await api.smartPaste(text);
        setSnapshot(res.snapshot);
        notify(res.message);
      } catch (err) {
        notify(formatError(err), true);
      }
    },
    [notify],
  );

  const handleImportUrl = useCallback(
    async (url: string, name?: string) => {
      await runSnapshotAction(() => api.importUrl(url, name), '已拉取配置');
    },
    [runSnapshotAction],
  );

  const handleImportYaml = useCallback(
    async (name: string, rawYaml: string) => {
      await runSnapshotAction(() => api.importYaml(name, rawYaml), `已导入 ${name}`);
    },
    [runSnapshotAction],
  );

  const handleUpdateSettings = useCallback(
    async (settings: DesktopSettings) => {
      await runSnapshotAction(() => api.updateSettings(settings));
    },
    [runSnapshotAction],
  );

  const handleToggleTheme = useCallback(async () => {
    if (!snapshot) return;
    const nextTheme = snapshot.settings.theme === 'dark' ? 'light' : 'dark';
    await handleUpdateSettings({ ...snapshot.settings, theme: nextTheme });
  }, [snapshot, handleUpdateSettings]);

  const handleDetectMihomo = useCallback(async () => {
    if (!snapshot) return;
    try {
      const res = await api.detectMihomoController(snapshot.settings);
      if (res.snapshot) {
        setSnapshot(res.snapshot);
      }
      if (res.apiUrl) {
        notify(`已连接 ${res.apiUrl}`);
      } else {
        notify('未探测到控制器', true);
      }
    } catch (err) {
      notify(formatError(err), true);
    }
  }, [snapshot, notify]);

  const handleTestNodes = useCallback(
    async (nodes: ProxyNode[]) => {
      if (nodes.length === 0) return;
      setTestingLatency(true);
      setLatencies((prev) => {
        const next = { ...prev };
        for (const n of nodes) {
          next[n.id] = { testing: true };
        }
        return next;
      });
      try {
        const map = await api.testNodesLatency(nodes);
        let okCount = 0;
        setLatencies((prev) => {
          const next = { ...prev };
          for (const n of nodes) {
            const st = map[n.id] ?? map[n.name] ?? { testing: false, latencyMs: null, error: '超时' };
            if (typeof st.latencyMs === 'number') okCount++;
            next[n.id] = st;
            next[n.name] = st;
          }
          return next;
        });
        if (nodes.length > 1) {
          notify(`已连通 ${okCount}/${nodes.length}`);
        }
      } catch (err) {
        setLatencies((prev) => {
          const next = { ...prev };
          for (const n of nodes) {
            next[n.id] = { testing: false, latencyMs: null, error: '超时' };
          }
          return next;
        });
        notify(formatError(err), true);
      } finally {
        setTestingLatency(false);
      }
    },
    [notify],
  );

  const handleTestPoolNodes = useCallback(
    async (entries: GlobalPoolNode[]) => {
      if (entries.length === 0) return;
      setTestingPool(true);
      setPoolLatencies((prev) => {
        const next = { ...prev };
        for (const e of entries) {
          next[e.key] = { testing: true };
          next[e.node.id] = { testing: true };
        }
        return next;
      });
      try {
        const nodes = entries.map((e) => e.node);
        const map = await api.testNodesLatency(nodes);
        let okCount = 0;
        setPoolLatencies((prev) => {
          const next = { ...prev };
          for (const e of entries) {
            const st =
              map[e.node.id] ??
              map[e.key] ??
              map[e.node.name] ?? { testing: false, latencyMs: null, error: '超时' };
            if (typeof st.latencyMs === 'number') okCount++;
            next[e.key] = st;
            next[e.node.id] = st;
            next[e.node.name] = st;
          }
          return next;
        });
        if (entries.length > 1) {
          notify(`已连通 ${okCount}/${entries.length}`);
        }
      } catch (err) {
        setPoolLatencies((prev) => {
          const next = { ...prev };
          for (const e of entries) {
            const fail: LatencyState = { testing: false, latencyMs: null, error: '超时' };
            next[e.key] = fail;
            next[e.node.id] = fail;
          }
          return next;
        });
        notify(formatError(err), true);
      } finally {
        setTestingPool(false);
      }
    },
    [notify],
  );

  const handleExportBackup = useCallback(async () => {
    try {
      const b64 = await api.exportBackupBase64();
      const bytes = base64ToUint8Array(b64);
      const blob = new Blob([bytes.buffer as ArrayBuffer], {
        type: 'application/octet-stream',
      });
      const url = URL.createObjectURL(blob);
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(
        d.getDate(),
      ).padStart(2, '0')}`;
      const a = document.createElement('a');
      a.href = url;
      a.download = `configbox-${stamp}.configbox`;
      a.click();
      URL.revokeObjectURL(url);
      notify('已导出备份');
    } catch (err) {
      notify(formatError(err), true);
    }
  }, [notify]);

  const handleImportBackup = useCallback(
    async (dataB64: string, merge: boolean) => {
      await runSnapshotAction(
        () => api.importBackupBase64(dataB64, merge),
        merge ? '已合并备份' : '已覆盖恢复',
      );
    },
    [runSnapshotAction],
  );

  const handleCopyProfileLink = useCallback(
    async (profile: ProfileMeta) => {
      if (!snapshot) return;
      const slug = `${profile.alias || profile.id}.yaml`;
      const link = `http://127.0.0.1:${snapshot.settings.subPort}/sub/${encodeURIComponent(slug)}`;
      await navigator.clipboard.writeText(link);
      notify('已复制链接');
    },
    [snapshot, notify],
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      if (key === 'b') {
        e.preventDefault();
        setLeftOpen((v) => !v);
        return;
      }
      if (e.key === '\\') {
        e.preventDefault();
        setYamlOpen((v) => !v);
        return;
      }
      if (key === 'k') {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }
      if (key === 's') {
        e.preventDefault();
        void handleReloadMihomo();
        return;
      }

      if (isEditableTarget(e.target)) return;

      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        void handleUndo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        void handleRedo();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleReloadMihomo, handleUndo, handleRedo]);

  // Global Ctrl+V smart paste outside inputs
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (isEditableTarget(e.target)) return;
      const text = e.clipboardData?.getData('text/plain')?.trim();
      if (!text) return;
      e.preventDefault();
      if (/^https?:\/\/\S+$/i.test(text) && !text.includes('\n')) {
        setPendingUrlImport(text);
      } else {
        void handleSmartPaste(text);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleSmartPaste]);

  // Global file drag-and-drop (.yaml / .yml / .configbox)
  useEffect(() => {
    const isExternalFileDrag = (e: DragEvent): boolean => {
      if (!e.dataTransfer) return false;
      const types = Array.from(e.dataTransfer.types);
      return types.includes('Files') && !types.includes('application/configbox-nodes');
    };

    const onDragOver = (e: DragEvent) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      setFileDragActive(true);
    };

    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) {
        setFileDragActive(false);
      }
    };

    const onDrop = async (e: DragEvent) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      setFileDragActive(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      for (const file of files) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.configbox') || lower.endsWith('.zip')) {
          const buf = await file.arrayBuffer();
          await handleImportBackup(arrayBufferToBase64(buf), true);
        } else if (
          lower.endsWith('.yaml') ||
          lower.endsWith('.yml') ||
          lower.endsWith('.txt') ||
          lower.endsWith('.conf')
        ) {
          const content = await file.text();
          const name = file.name.replace(/\.(ya?ml|txt|conf)$/i, '') || '导入配置';
          await handleImportYaml(name, content);
          setSection('profile');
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
  }, [handleImportBackup, handleImportYaml]);

  if (loading || !snapshot) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-app-bg text-app-muted text-[13px]">
        加载中...
      </div>
    );
  }

  const active = snapshot.activeProfile;

  return (
    <div className="h-screen w-screen flex flex-col bg-app-bg text-app-text overflow-hidden relative">
      {/* Top Header */}
      <TopBar
        snapshot={snapshot}
        leftOpen={leftOpen}
        yamlOpen={yamlOpen}
        reloadingMihomo={reloadingMihomo}
        pendingUrlImport={pendingUrlImport}
        onClearPendingUrl={() => setPendingUrlImport(null)}
        onToggleLeft={() => setLeftOpen((v) => !v)}
        onToggleYaml={() => setYamlOpen((v) => !v)}
        onSelectProfile={handleSelectProfile}
        onRenameProfile={(id, newName) =>
          runSnapshotAction(() => api.renameProfile(id, newName))
        }
        onUndo={handleUndo}
        onRedo={handleRedo}
        onSmartPaste={handleSmartPaste}
        onImportUrl={handleImportUrl}
        onReloadMihomo={handleReloadMihomo}
        onToggleTheme={handleToggleTheme}
        onOpenQr={() => setQrOpen(true)}
        onOpenExport={(rect) => setExportAnchor(rect)}
        onOpenCommandPalette={() => setCmdOpen(true)}
        onOpenMihomoSettings={() => {
          setSection('profile');
          setProfileTab('settings');
        }}
      />

      {/* 3-Pane Studio Body */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {leftOpen && (
          <LeftSidebar
            snapshot={snapshot}
            section={section}
            onChangeSection={(s) => setSection(s)}
            onSelectProfile={handleSelectProfile}
            onCreateBlank={(name) =>
              runSnapshotAction(() => api.createBlankProfile(name, true), `已创建 ${name}`)
            }
            onImportYaml={handleImportYaml}
            onImportUrl={handleImportUrl}
            onRenameProfile={(id, newName) =>
              runSnapshotAction(() => api.renameProfile(id, newName))
            }
            onDuplicateProfile={(id) =>
              runSnapshotAction(() => api.duplicateProfile(id), '已复制副本')
            }
            onDeleteProfile={(id) =>
              runSnapshotAction(() => api.deleteProfile(id), '已删除')
            }
            onRefreshSubscription={(id) =>
              runSnapshotAction(() => api.refreshProfileSubscription(id), '订阅已更新')
            }
            onSyncFromPool={(id) =>
              runSnapshotAction(() => api.syncProfileFromPool(id), '已同步节点池')
            }
            onComposeWithBase={(id) => {
              setComposerBaseId(id);
              setSection('composer');
            }}
            onCopyProfileLink={handleCopyProfileLink}
            onDropNodesToProfile={(nodeIds, targetProfileId, moveNodes, targetGroups) =>
              runSnapshotAction(
                () => api.transferNodes(nodeIds, targetProfileId, moveNodes, targetGroups),
                `已${moveNodes ? '移动' : '复制'} ${nodeIds.length} 个节点`,
              )
            }
          />
        )}

        {/* Center Main Workspace */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-app-bg">
          {section === 'pool' && (
            <GlobalPoolView
              snapshot={snapshot}
              poolLatencies={poolLatencies}
              testingPool={testingPool}
              onTestPoolNodes={handleTestPoolNodes}
              onAddFromPool={(poolKeys, targetProfileId, targetGroups) =>
                runSnapshotAction(
                  () => api.addNodesFromPool(poolKeys, targetProfileId, targetGroups),
                  `已加入 ${poolKeys.length} 个节点`,
                )
              }
            />
          )}

          {section === 'composer' && (
            <ComposerView
              snapshot={snapshot}
              initialBaseProfileId={composerBaseId}
              onClearInitialBase={() => setComposerBaseId(null)}
              onCompose={async (params) => {
                await runSnapshotAction(
                  () => api.composeProfile(params),
                  `已生成 ${params.name}`,
                );
                setSection('profile');
                setProfileTab('nodes');
              }}
            />
          )}

          {section === 'subs' && (
            <SubsView
              snapshot={snapshot}
              onUpsertSub={(sub: NodeSubscription, fetchNow: boolean) =>
                runSnapshotAction(
                  () => api.upsertNodeSubscription(sub, fetchNow),
                  '订阅源已更新',
                )
              }
              onRefreshSub={(subId) =>
                runSnapshotAction(
                  () => api.refreshNodeSubscription(subId),
                  '订阅源已更新',
                )
              }
              onRefreshAllSubs={() =>
                runSnapshotAction(
                  () => api.refreshAllNodeSubscriptions(),
                  '全部订阅已更新',
                )
              }
              onDeleteSub={(subId, removeNodes) =>
                runSnapshotAction(
                  () => api.deleteNodeSubscription(subId, removeNodes),
                  '已移除订阅源',
                )
              }
              onRefreshProfileSub={(profileId) =>
                runSnapshotAction(
                  () => api.refreshProfileSubscription(profileId),
                  '主订阅已更新',
                )
              }
            />
          )}

          {section === 'profile' && (
            <>
              {/* Profile Sub-Navigation Tabs */}
              <div className="h-9 px-3 bg-app-panel border-b border-app-border flex items-center gap-1 shrink-0 select-none">
                <button
                  type="button"
                  onClick={() => setProfileTab('nodes')}
                  className={`h-7 px-2.5 rounded inline-flex items-center gap-1.5 text-[12px] font-medium transition-colors ${
                    profileTab === 'nodes'
                      ? 'bg-app-active text-blue-600 dark:text-blue-400'
                      : 'text-app-muted hover:text-app-text hover:bg-app-hover'
                  }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  <span>节点</span>
                  {active && (
                    <span className="text-[11px] tabular-nums opacity-75">
                      {active.proxies.length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setProfileTab('groups')}
                  className={`h-7 px-2.5 rounded inline-flex items-center gap-1.5 text-[12px] font-medium transition-colors ${
                    profileTab === 'groups'
                      ? 'bg-app-active text-blue-600 dark:text-blue-400'
                      : 'text-app-muted hover:text-app-text hover:bg-app-hover'
                  }`}
                >
                  <GitMerge className="w-3.5 h-3.5" />
                  <span>策略组</span>
                  {active && (
                    <span className="text-[11px] tabular-nums opacity-75">
                      {active.proxyGroups.length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setProfileTab('rules')}
                  className={`h-7 px-2.5 rounded inline-flex items-center gap-1.5 text-[12px] font-medium transition-colors ${
                    profileTab === 'rules'
                      ? 'bg-app-active text-blue-600 dark:text-blue-400'
                      : 'text-app-muted hover:text-app-text hover:bg-app-hover'
                  }`}
                >
                  <ListFilter className="w-3.5 h-3.5" />
                  <span>规则</span>
                  {active && (
                    <span className="text-[11px] tabular-nums opacity-75">
                      {active.rules.length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setProfileTab('settings')}
                  className={`h-7 px-2.5 rounded inline-flex items-center gap-1.5 text-[12px] font-medium transition-colors ${
                    profileTab === 'settings'
                      ? 'bg-app-active text-blue-600 dark:text-blue-400'
                      : 'text-app-muted hover:text-app-text hover:bg-app-hover'
                  }`}
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>设置</span>
                </button>
              </div>

              {/* Active Tab Content */}
              <div className="flex-1 min-h-0 overflow-hidden">
                {profileTab === 'nodes' && (
                  <NodesTableView
                    snapshot={snapshot}
                    latencies={latencies}
                    testingLatency={testingLatency}
                    onSaveProfile={handleSaveProfile}
                    onTestNodes={handleTestNodes}
                    onResolveDomain={(domain) => api.resolveDomainIps(domain)}
                    onConvertDomainToIp={(nodeIds, chosenIp) =>
                      runSnapshotAction(
                        () => api.convertNodesDomainToIp(nodeIds, chosenIp),
                        '已转 IP',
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
                    onParseRawYaml={(yaml) => api.parseRawNodeYaml(yaml)}
                    onNotify={(msg) => notify(msg)}
                  />
                )}

                {profileTab === 'groups' && (
                  <GroupsShuttleView
                    snapshot={snapshot}
                    onSaveProfile={handleSaveProfile}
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
                  />
                )}

                {profileTab === 'rules' && (
                  <RulesTableView
                    snapshot={snapshot}
                    onSaveProfile={handleSaveProfile}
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
                  />
                )}

                {profileTab === 'settings' && (
                  <BaseSettingsView
                    snapshot={snapshot}
                    isPortable={isPortable}
                    onSaveProfile={handleSaveProfile}
                    onUpdateSettings={(s) =>
                      runSnapshotAction(() => api.updateSettings(s), '已保存')
                    }
                    onResetLanToken={() =>
                      runSnapshotAction(() => api.resetLanToken(), '已重置口令')
                    }
                    onDetectMihomo={handleDetectMihomo}
                    onReloadMihomo={handleReloadMihomo}
                  />
                )}
              </div>
            </>
          )}
        </main>

        {/* Right YAML & Diff Pane */}
        {yamlOpen && (
          <YamlDiffPane
            compiledYaml={snapshot.compiledYaml}
            previousYaml={snapshot.previousYaml}
            onNotify={(msg) => notify(msg)}
          />
        )}
      </div>

      {/* Popovers & Command Palette */}
      <QrSharePopover
        open={qrOpen}
        snapshot={snapshot}
        onClose={() => setQrOpen(false)}
        onUpdateSettings={handleUpdateSettings}
        onResetLanToken={() =>
          runSnapshotAction(() => api.resetLanToken(), '已重置口令')
        }
        onNotify={(msg) => notify(msg)}
      />

      <ExportMenuPopover
        anchorRect={exportAnchor}
        snapshot={snapshot}
        onClose={() => setExportAnchor(null)}
        onOpenQr={() => setQrOpen(true)}
        onExportBackup={handleExportBackup}
        onImportBackup={handleImportBackup}
        onNotify={(msg) => notify(msg)}
      />

      <CommandPalette
        open={cmdOpen}
        snapshot={snapshot}
        onClose={() => setCmdOpen(false)}
        onNavigate={(sec, tab) => {
          setSection(sec);
          if (tab) setProfileTab(tab);
        }}
        onSelectProfile={handleSelectProfile}
        onReloadMihomo={handleReloadMihomo}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onToggleTheme={handleToggleTheme}
        onOpenQr={() => setQrOpen(true)}
        onExportBackup={handleExportBackup}
        onRefreshAllSubs={() =>
          runSnapshotAction(() => api.refreshAllNodeSubscriptions(), '全部订阅已更新')
        }
      />

      {/* File Drop Indicator */}
      {fileDragActive && (
        <div className="fixed inset-2 z-50 rounded-lg border-2 border-dashed border-blue-500 bg-blue-500/10 pointer-events-none flex items-center justify-center">
          <div className="px-4 py-2 rounded-md bg-app-panel border border-app-borderStrong shadow-lg text-[13px] font-medium text-blue-600 dark:text-blue-400">
            释放导入文件
          </div>
        </div>
      )}

      {/* Minimalist Bottom Toast */}
      {toast && (
        <div
          className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-md shadow-lg border text-[12px] font-medium pointer-events-none ${
            toast.isError
              ? 'bg-rose-600 border-rose-500 text-white'
              : 'bg-slate-900 dark:bg-slate-100 border-slate-700 dark:border-slate-300 text-white dark:text-slate-900'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}

export default App;
