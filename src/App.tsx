import React, { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  FolderKanban,
  FolderOpen,
  GitFork,
  Globe,
  ListFilter,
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
  ProxyNode,
  SplitProfile,
} from './types';
import { ProfilesTab } from './components/ProfilesTab';
import { NodesTab } from './components/NodesTab';
import { GroupsTab } from './components/GroupsTab';
import { RulesTab } from './components/RulesTab';
import { ExportTab } from './components/ExportTab';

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

export function App() {
  const [snapshot, setSnapshot] = useState<PoolSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<AppModule>('profiles');

  const [latencies, setLatencies] = useState<Record<string, LatencyState>>({});
  const [testingLatency, setTestingLatency] = useState(false);
  const [poolLatencies, setPoolLatencies] = useState<Record<string, LatencyState>>({});
  const [testingPool, setTestingPool] = useState(false);
  const [fileDragActive, setFileDragActive] = useState(false);

  const [toast, setToast] = useState<{
    id: number;
    text: string;
    isError?: boolean;
  } | null>(null);

  const notify = useCallback((text: string, isError = false) => {
    setToast({ id: Date.now(), text, isError });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      setToast((cur) => (cur?.id === toast.id ? null : cur));
    }, 2500);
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
      setLatencies({});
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

  const handleCreateBlank = useCallback(
    async (name = '自建配置', withStarter = true) => {
      await runSnapshotAction(
        () => api.createBlankProfile(name, withStarter),
        `已创建 ${name}`,
      );
    },
    [runSnapshotAction],
  );

  const handleImportYaml = useCallback(
    async (name: string, rawYaml: string) => {
      await runSnapshotAction(
        () => api.importYaml(name, rawYaml),
        `已导入 ${name}`,
      );
    },
    [runSnapshotAction],
  );

  const handleImportUrl = useCallback(
    async (url: string, name?: string) => {
      await runSnapshotAction(() => api.importUrl(url, name), '已拉取订阅配置');
    },
    [runSnapshotAction],
  );

  const handleImportDemo = useCallback(async () => {
    await runSnapshotAction(
      () => api.importYaml('示例配置', SAMPLE_CLASH_YAML),
      '已导入示例配置',
    );
  }, [runSnapshotAction]);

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
            const st = map[n.id] ??
              map[n.name] ?? { testing: false, latencyMs: null, error: '超时' };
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
            const st = map[e.node.id] ??
              map[e.key] ??
              map[e.node.name] ?? {
                testing: false,
                latencyMs: null,
                error: '超时',
              };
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
            const fail: LatencyState = {
              testing: false,
              latencyMs: null,
              error: '超时',
            };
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
      <div className="h-screen w-screen flex items-center justify-center bg-[#F8FAFC] text-[#64748B] text-[13.5px]">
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
  ];

  return (
    <div className="h-screen w-screen flex flex-col bg-[#F8FAFC] text-[#0F172A] overflow-hidden relative">
      {/* TopBar (56px) */}
      <header className="h-14 shrink-0 px-5 bg-[#FFFFFF] border-b border-[#E2E8F0] flex items-center justify-between gap-4 select-none z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <PixelChickLogo />
          <span className="text-[18px] font-bold text-[#0F172A] tracking-tight">
            ConfigBox
          </span>
          {active && (
            <button
              type="button"
              onClick={() => setActiveTab('profiles')}
              className="ml-1 max-w-[240px] truncate px-3 py-1 rounded-full bg-[#F8FAFC] hover:bg-slate-100 border border-[#E2E8F0] text-[12.5px] font-medium text-[#0F172A] transition-colors"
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
                ? 'bg-[#ECFDF5] border-[#059669]/30 text-[#059669] hover:bg-[#ECFDF5]/80'
                : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#64748B] hover:text-[#0F172A]'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                snapshot.subServerRunning ? 'bg-[#059669]' : 'bg-slate-400'
              }`}
            />
            <span>SUB :{subPort}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              api.openDataDir().catch((err) => notify(formatError(err), true));
            }}
            className="h-8 px-3 rounded-xl bg-[#FFFFFF] hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[#64748B]" />
            <span>BoxConfig</span>
          </button>
        </div>
      </header>

      {/* Main Layout Below TopBar */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Navigation Rail (176px) */}
        <aside className="w-[176px] shrink-0 bg-[#FFFFFF] border-r border-[#E2E8F0] px-3 py-4 flex flex-col gap-1 select-none">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isSelected = activeTab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveTab(item.key)}
                className={`w-full h-10 px-3.5 rounded-xl flex items-center justify-between text-[13.5px] transition-colors ${
                  isSelected
                    ? 'bg-[#E0F2FE] text-[#0284C7] font-semibold'
                    : 'text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC] font-medium'
                }`}
              >
                <span className="inline-flex items-center gap-2.5">
                  <Icon
                    className={`w-4 h-4 ${
                      isSelected ? 'text-[#0284C7]' : 'text-[#64748B]'
                    }`}
                  />
                  <span>{item.label}</span>
                </span>
                {typeof item.count === 'number' && (
                  <span
                    className={`font-mono text-[11.5px] tabular-nums ${
                      isSelected ? 'text-[#0284C7]' : 'text-[#64748B]/80'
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
        <main className="flex-1 min-w-0 overflow-y-auto bg-[#F8FAFC]">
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
                onNotify={notify}
              />
            )}

            {activeTab === 'nodes' && (
              <NodesTab
                snapshot={snapshot}
                latencies={latencies}
                testingLatency={testingLatency}
                poolLatencies={poolLatencies}
                testingPool={testingPool}
                onSaveProfile={handleSaveProfile}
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
                onToggleSubServer={(running, port) =>
                  runSnapshotAction(() => api.toggleSubServer(running, port))
                }
                onOpenClashImport={(subUrl) => api.openClashImport(subUrl)}
                onCreateBlankProfile={handleCreateBlank}
                onNotify={notify}
              />
            )}
          </div>
        </main>
      </div>

      {/* File Drop Overlay */}
      {fileDragActive && (
        <div className="fixed inset-0 z-40 bg-[#0284C7]/10 backdrop-blur-[1px] border-2 border-dashed border-[#0284C7] m-3 rounded-2xl flex items-center justify-center pointer-events-none">
          <div className="px-5 py-3 rounded-xl bg-[#FFFFFF] border border-[#E2E8F0] shadow-lg text-[14px] font-semibold text-[#0284C7]">
            松开以导入 YAML 配置
          </div>
        </div>
      )}

      {/* Bottom-Right Toast */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl border shadow-lg text-[13px] font-medium transition-all ${
            toast.isError
              ? 'bg-[#FFFFFF] border-[#DC2626]/40 text-[#DC2626]'
              : 'bg-[#FFFFFF] border-[#059669]/40 text-[#0F172A]'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}

export default App;
