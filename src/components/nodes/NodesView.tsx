import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Edit3,
  Gauge,
  Globe,
  GripVertical,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { copyToClipboard } from '../../utils/clipboard';
import {
  formatSubscriptionUserinfo,
  isIpLiteral,
  type ExternalSubscription,
  type LatencyState,
  type ProxyNode,
  type SpeedtestMode,
  type SpeedtestProgressSummary,
  type SpeedtestSettings,
  type SpeedtestSort,
  type WorkspaceSnapshot,
} from '../../types';
import { ModalShell } from '../common/ModalShell';
import {
  SpeedtestModePill,
  SpeedtestSettingsPopover,
  nextSortMode,
  sortItemsBySpeedtest,
  sortModeLabel,
} from '../common/SpeedtestBar';
import {
  BatchRenameModal,
  BatchTagModal,
  BindRelayModal,
  EditNodeModal,
  ExternalSubModal,
} from './NodeModals';
import { NodeTable } from './NodeTable';

const PAGE_STEP = 150;

function formatTimestamp(ms: number): string {
  if (!ms || ms <= 0) return '未更新';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function SortableTagChip({
  tag,
  count,
  selected,
  onSelect,
}: {
  tag: string;
  count: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: tag });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`inline-flex items-center rounded-lg border text-[12px] transition-colors ${
        selected
          ? 'cb-badge-jade font-semibold'
          : 'bg-[#F3F6F6] border-[#C4D2D0] text-[#4C6366] hover:text-[#1B2C2E] hover:border-[#A6B9B6]'
      }`}
    >
      <span
        {...attributes}
        {...listeners}
        title="拖拽调整该标签节点排序"
        className="pl-1.5 pr-0.5 py-1 cursor-grab active:cursor-grabbing text-[#6F8588] hover:text-[#1B2C2E]"
      >
        <GripVertical className="w-3 h-3" />
      </span>
      <button
        type="button"
        onClick={onSelect}
        className="pr-2.5 pl-0.5 py-1 inline-flex items-center gap-1"
      >
        <span>{tag}</span>
        <span className="font-mono text-[11px] opacity-75">({count})</span>
      </button>
    </div>
  );
}

export interface NodesViewProps {
  snapshot: WorkspaceSnapshot;
  latencies: Record<string, LatencyState>;
  testingLatency: boolean;
  latencyProgress: SpeedtestProgressSummary | null;
  speedtestMode: SpeedtestMode;
  speedtestSettings: SpeedtestSettings;
  onChangeSpeedtestMode: (mode: SpeedtestMode) => void;
  onChangeSpeedtestSettings: (patch: Partial<SpeedtestSettings>) => void;
  onCancelSpeedtest: () => Promise<void>;
  onTestNodes: (nodes: ProxyNode[], modeOverride?: SpeedtestMode) => Promise<void>;
  onImportNodesRaw: (rawText: string, tags: string[]) => Promise<boolean>;
  onUpdateNode: (node: ProxyNode) => Promise<boolean>;
  onRenameNode: (nodeId: string, newName: string) => Promise<boolean>;
  onDeleteNodes: (nodeIds: string[]) => Promise<boolean>;
  onReorderNodes: (orderedIds: string[]) => Promise<boolean>;
  onReorderNodesByTags: (tagOrder: string[]) => Promise<boolean>;
  onBatchTagNodes: (
    nodeIds: string[],
    tags: string[],
    mode: 'add' | 'replace' | 'remove',
  ) => Promise<boolean>;
  onBatchRenameNodes: (
    nodeIds: string[],
    prefix: string,
    findText: string,
    replaceText: string,
  ) => Promise<boolean>;
  onBatchBindRelay: (nodeIds: string[], entryProxy: string | null) => Promise<boolean>;
  onConvertDomainToIp: (nodeIds: string[], chosenIp?: string) => Promise<boolean>;
  onRestoreDomain: (nodeIds: string[]) => Promise<boolean>;
  onExportUris: (nodes: ProxyNode[]) => Promise<string[]>;
  onUpsertExternalSub: (sub: ExternalSubscription, fetchNow?: boolean) => Promise<boolean>;
  onRefreshExternalSub: (subId: string) => Promise<boolean>;
  onRefreshAllExternalSubs: () => Promise<boolean>;
  onDeleteExternalSub: (subId: string, removeNodes: boolean) => Promise<boolean>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export const NodesView: React.FC<NodesViewProps> = ({
  snapshot,
  latencies,
  testingLatency,
  latencyProgress,
  speedtestMode,
  speedtestSettings,
  onChangeSpeedtestMode,
  onChangeSpeedtestSettings,
  onCancelSpeedtest,
  onTestNodes,
  onImportNodesRaw,
  onUpdateNode,
  onRenameNode,
  onDeleteNodes,
  onReorderNodes,
  onReorderNodesByTags,
  onBatchTagNodes,
  onBatchRenameNodes,
  onBatchBindRelay,
  onConvertDomainToIp,
  onRestoreDomain,
  onExportUris,
  onUpsertExternalSub,
  onRefreshExternalSub,
  onRefreshAllExternalSubs,
  onDeleteExternalSub,
  onNotify,
}) => {
  const nodes = snapshot.nodes;
  const subs = snapshot.externalSubscriptions;

  // Quick Import & External Subscriptions Drawer
  const [importOpen, setImportOpen] = useState(false);
  const [importTab, setImportTab] = useState<'paste' | 'subs'>('paste');
  const [pasteText, setPasteText] = useState('');
  const [pasteTag, setPasteTag] = useState('手动输入');
  const [importing, setImporting] = useState(false);

  // Filters & Sort
  const [searchQuery, setSearchQuery] = useState('');
  const [protoFilter, setProtoFilter] = useState('全部');
  const [tagFilter, setTagFilter] = useState('全部');
  const [nodeSort, setNodeSort] = useState<SpeedtestSort>('default');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);

  // Selection
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastClickedIdRef = useRef<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // Modals
  const [editingNode, setEditingNode] = useState<ProxyNode | null>(null);
  const [relayTargetNodes, setRelayTargetNodes] = useState<ProxyNode[] | null>(null);
  const [showBatchTag, setShowBatchTag] = useState(false);
  const [showBatchRename, setShowBatchRename] = useState(false);
  const [showCleanTimeout, setShowCleanTimeout] = useState(false);
  const [subModalTarget, setSubModalTarget] = useState<{
    open: boolean;
    sub: ExternalSubscription | null;
  }>({ open: false, sub: null });
  const [deletingSub, setDeletingSub] = useState<ExternalSubscription | null>(null);
  const [deleteSubRemoveNodes, setDeleteSubRemoveNodes] = useState(true);
  const [subBusy, setSubBusy] = useState(false);

  useEffect(() => {
    const valid = new Set(nodes.map((n) => n.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (valid.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [nodes]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        if (editingNode || relayTargetNodes || showBatchTag || showBatchRename) return;
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingNode, relayTargetNodes, showBatchTag, showBatchRename]);

  const protoCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of nodes) {
      const key = n.type.toUpperCase();
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [nodes]);

  const orderedTagsWithCount = useMemo(() => {
    const order: string[] = [];
    const counts = new Map<string, number>();
    for (const n of nodes) {
      for (const raw of n.tags) {
        const t = raw.trim();
        if (!t) continue;
        if (!counts.has(t)) order.push(t);
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return order.map((tag) => ({ tag, count: counts.get(tag) ?? 0 }));
  }, [nodes]);

  const existingTagList = useMemo(
    () => orderedTagsWithCount.map((x) => x.tag),
    [orderedTagsWithCount],
  );

  const effectiveProto =
    protoFilter === '全部' || protoCounts.some(([p]) => p === protoFilter)
      ? protoFilter
      : '全部';
  const effectiveTag =
    tagFilter === '全部' || existingTagList.includes(tagFilter) ? tagFilter : '全部';

  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const base = nodes.filter((n) => {
      if (effectiveProto !== '全部' && n.type.toUpperCase() !== effectiveProto) {
        return false;
      }
      if (effectiveTag !== '全部' && !n.tags.includes(effectiveTag)) {
        return false;
      }
      if (!q) return true;
      return (
        n.name.toLowerCase().includes(q) ||
        n.server.toLowerCase().includes(q) ||
        n.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
    return sortItemsBySpeedtest(base, (n) => latencies[n.id], nodeSort);
  }, [nodes, effectiveProto, effectiveTag, searchQuery, latencies, nodeSort]);

  const selectedNodes = useMemo(
    () => filteredNodes.filter((n) => selectedIds.has(n.id)),
    [filteredNodes, selectedIds],
  );

  const failedFilteredNodes = useMemo(() => {
    if (testingLatency) return [];
    return filteredNodes.filter((n) => {
      const l = latencies[n.id];
      return l && !l.testing && typeof l.latencyMs !== 'number';
    });
  }, [filteredNodes, latencies, testingLatency]);

  const domainNodes = useMemo(
    () => filteredNodes.filter((n) => !isIpLiteral(n.server)),
    [filteredNodes],
  );

  const restorableNodes = useMemo(
    () =>
      filteredNodes.filter(
        (n) => isIpLiteral(n.server) && Boolean(n.originalDomain?.trim()),
      ),
    [filteredNodes],
  );

  const entryCandidates = useMemo(() => {
    const activeOut =
      snapshot.outputs.find((o) => o.id === snapshot.activeOutputId) ??
      snapshot.outputs[0];
    const tpl = snapshot.templates.find((t) => t.id === activeOut?.templateId);
    const groups =
      activeOut?.groupMode === 'board'
        ? activeOut.customGroups
        : tpl?.proxyGroups ?? [];
    const set = new Set<string>([
      ...groups.map((g) => g.name),
      ...nodes.map((n) => n.name),
    ]);
    return Array.from(set);
  }, [snapshot.outputs, snapshot.activeOutputId, snapshot.templates, nodes]);

  const canReorderRows =
    searchQuery.trim() === '' &&
    effectiveProto === '全部' &&
    effectiveTag === '全部' &&
    nodeSort === 'default';

  const tagSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const handleTagDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIdx = existingTagList.indexOf(String(active.id));
    const newIdx = existingTagList.indexOf(String(over.id));
    if (oldIdx < 0 || newIdx < 0) return;
    const nextOrder = arrayMove(existingTagList, oldIdx, newIdx);
    void onReorderNodesByTags(nextOrder);
  };

  const toggleSelect = (id: string, shiftKey: boolean) => {
    if (shiftKey && lastClickedIdRef.current) {
      const a = filteredNodes.findIndex((n) => n.id === lastClickedIdRef.current);
      const b = filteredNodes.findIndex((n) => n.id === id);
      if (a >= 0 && b >= 0) {
        const [start, end] = a <= b ? [a, b] : [b, a];
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (let i = start; i <= end; i += 1) {
            next.add(filteredNodes[i].id);
          }
          return next;
        });
        lastClickedIdRef.current = id;
        return;
      }
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    lastClickedIdRef.current = id;
  };

  const handleImportPaste = async () => {
    if (!pasteText.trim() || importing) return;
    setImporting(true);
    try {
      const tags = pasteTag
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const ok = await onImportNodesRaw(pasteText, tags);
      if (ok) {
        setPasteText('');
        setImportOpen(false);
      }
    } finally {
      setImporting(false);
    }
  };

  const handleCopyUris = async (targetNodes: ProxyNode[]) => {
    if (targetNodes.length === 0) return;
    const uris = await onExportUris(targetNodes);
    if (uris.length === 0) {
      onNotify('无可导出的 URI 链接', true);
      return;
    }
    try {
      await copyToClipboard(uris.join('\n'));
      onNotify(`已复制 ${uris.length} 条 URI`);
    } catch {
      onNotify('复制失败', true);
    }
  };

  const copyEgressIp = async (ip: string) => {
    try {
      await copyToClipboard(ip);
      onNotify(`已复制 ${ip}`);
    } catch {
      onNotify('复制失败', true);
    }
  };

  const selectedDomainIds = selectedNodes
    .filter((n) => !isIpLiteral(n.server))
    .map((n) => n.id);
  const selectedRestorableIds = selectedNodes
    .filter((n) => isIpLiteral(n.server) && Boolean(n.originalDomain?.trim()))
    .map((n) => n.id);

  return (
    <div className="space-y-3.5">
      {/* Top Collapsible Import & External Subscriptions Card */}
      <div className="cb-card overflow-hidden">
        <div className="px-4 py-2.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setImportTab('paste');
                setImportOpen((v) => !v);
              }}
              className="h-8 px-3 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>导入节点</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setImportTab('subs');
                setImportOpen((v) => (importTab === 'subs' ? !v : true));
              }}
              className={`h-8 px-3 rounded-lg border text-[12.5px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                importOpen && importTab === 'subs'
                  ? 'cb-badge-jade'
                  : 'cb-btn-secondary'
              }`}
            >
              <CloudDownload className="w-3.5 h-3.5" />
              <span>外部订阅 ({subs.length})</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setImportOpen((v) => !v)}
            className="h-7 px-2 cb-btn-ghost text-[12px] inline-flex items-center gap-1"
          >
            <span>{importOpen ? '收起' : '展开'}</span>
            {importOpen ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </button>
        </div>

        {importOpen && (
          <div className="px-4 pb-4 pt-2 border-t border-[#C4D2D0] space-y-3 bg-[#E8EEED]/60">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="p-0.5 rounded-lg bg-[#DCE5E4] border border-[#C4D2D0] inline-flex">
                <button
                  type="button"
                  onClick={() => setImportTab('paste')}
                  className={`h-7 px-3 rounded-md text-[12px] transition-colors ${
                    importTab === 'paste'
                      ? 'bg-[#F3F6F6] text-[#0B5A54] font-semibold shadow-sm'
                      : 'text-[#4C6366] hover:text-[#1B2C2E]'
                  }`}
                >
                  粘贴节点 / YAML
                </button>
                <button
                  type="button"
                  onClick={() => setImportTab('subs')}
                  className={`h-7 px-3 rounded-md text-[12px] transition-colors ${
                    importTab === 'subs'
                      ? 'bg-[#F3F6F6] text-[#0B5A54] font-semibold shadow-sm'
                      : 'text-[#4C6366] hover:text-[#1B2C2E]'
                  }`}
                >
                  外部订阅源 ({subs.length})
                </button>
              </div>

              {importTab === 'subs' && (
                <div className="flex items-center gap-2">
                  {subs.length > 0 && (
                    <button
                      type="button"
                      disabled={subBusy}
                      onClick={async () => {
                        setSubBusy(true);
                        try {
                          await onRefreshAllExternalSubs();
                        } finally {
                          setSubBusy(false);
                        }
                      }}
                      className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${subBusy ? 'animate-spin' : ''}`}
                      />
                      <span>全部更新</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSubModalTarget({ open: true, sub: null })}
                    className="h-7 px-2.5 cb-btn-primary text-[12px] font-medium inline-flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" />
                    <span>添加订阅</span>
                  </button>
                </div>
              )}
            </div>

            {importTab === 'paste' ? (
              <div className="space-y-2.5">
                <textarea
                  rows={5}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="粘贴 URI 节点链接（每行一条）、Base64 订阅内容或 Clash YAML proxies 片段..."
                  className="w-full p-3 cb-input font-mono text-[12px] resize-y"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap flex-1 min-w-[200px]">
                    <span className="text-[12px] text-[#4C6366] shrink-0">标签</span>
                    <input
                      type="text"
                      value={pasteTag}
                      onChange={(e) => setPasteTag(e.target.value)}
                      placeholder="手动输入"
                      className="h-8 w-44 px-2.5 cb-input text-[12.5px]"
                    />
                    {existingTagList.slice(0, 5).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setPasteTag(t)}
                        className="px-2 py-0.5 rounded-md bg-[#F3F6F6] border border-[#C4D2D0] text-[11.5px] text-[#4C6366] hover:text-[#0B5A54] hover:border-[#9AC4BD]"
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={!pasteText.trim() || importing}
                    onClick={() => void handleImportPaste()}
                    className="h-8 px-4 cb-btn-primary text-[12.5px] font-medium"
                  >
                    {importing ? '解析中...' : '保存入库'}
                  </button>
                </div>
              </div>
            ) : subs.length === 0 ? (
              <div className="py-5 text-center text-[12.5px] text-[#4C6366]">
                暂无外部订阅源
              </div>
            ) : (
              <div className="space-y-1.5">
                {subs.map((sub) => {
                  const quota = formatSubscriptionUserinfo(sub.userinfo);
                  return (
                    <div
                      key={sub.id}
                      className="bg-[#F3F6F6] border border-[#C4D2D0] rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[13px] font-semibold text-[#1B2C2E] truncate">
                            {sub.name}
                          </span>
                          <span className="px-1.5 py-0.5 rounded cb-badge-jade font-mono text-[11px] font-medium">
                            {sub.nodeCount} 节点
                          </span>
                          {sub.tag && (
                            <span className="px-1.5 py-0.5 rounded bg-[#DCE5E4] border border-[#C4D2D0] text-[#4C6366] text-[11px]">
                              {sub.tag}
                            </span>
                          )}
                          {quota && (
                            <span
                              className={`px-1.5 py-0.5 rounded font-mono text-[11px] ${
                                quota.expired
                                  ? 'cb-badge-rose'
                                  : 'bg-[#E8EEED] border border-[#C4D2D0] text-[#4C6366]'
                              }`}
                            >
                              {quota.text}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11.5px] text-[#6F8588] truncate">
                          {sub.url}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="font-mono text-[11.5px] text-[#6F8588] hidden sm:inline mr-1">
                          {formatTimestamp(sub.lastUpdatedAt)}
                        </span>
                        <button
                          type="button"
                          disabled={subBusy}
                          title="刷新订阅"
                          onClick={async () => {
                            setSubBusy(true);
                            try {
                              await onRefreshExternalSub(sub.id);
                            } finally {
                              setSubBusy(false);
                            }
                          }}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[#0F766E] hover:bg-[#D4E8E5] transition-colors"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${subBusy ? 'animate-spin' : ''}`}
                          />
                        </button>
                        <button
                          type="button"
                          title="编辑"
                          onClick={() => setSubModalTarget({ open: true, sub })}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[#4C6366] hover:text-[#1B2C2E] hover:bg-[#DCE5E4]"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="删除"
                          onClick={() => {
                            setDeleteSubRemoveNodes(true);
                            setDeletingSub(sub);
                          }}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[#6F8588] hover:text-[#AA303B] hover:bg-[#F4DFE0]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Filter & Speedtest Toolbar */}
      <div className="cb-card p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-[#6F8588] absolute left-3 inset-y-0 my-auto pointer-events-none" />
            <input
              ref={searchRef}
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setVisibleLimit(PAGE_STEP);
              }}
              placeholder="搜索节点名称、服务器地址或标签..."
              className="w-full h-8 pl-8 pr-7 cb-input text-[12.5px]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 inset-y-0 my-auto text-[#6F8588] hover:text-[#1B2C2E]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <SpeedtestModePill
            mode={speedtestMode}
            onChange={onChangeSpeedtestMode}
          />

          {testingLatency ? (
            <button
              type="button"
              onClick={() => void onCancelSpeedtest()}
              className="h-8 px-3 rounded-lg cb-badge-rose text-[12px] font-semibold font-mono tabular-nums inline-flex items-center gap-1.5"
            >
              <Square className="w-3 h-3 fill-current" />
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
              className="h-8 px-3 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1.5"
            >
              <Gauge className="w-3.5 h-3.5 text-[#0F766E]" />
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
            onClick={() => setNodeSort((s) => nextSortMode(s))}
            className={`h-8 px-2.5 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1 transition-colors ${
              nodeSort !== 'default' ? 'cb-badge-jade' : 'cb-btn-secondary'
            }`}
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
            <span>{sortModeLabel(nodeSort)}</span>
          </button>
        </div>

        {/* Protocol Pills with Counts */}
        {nodes.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setProtoFilter('全部')}
              className={`px-2.5 py-1 rounded-lg border text-[12px] transition-colors ${
                effectiveProto === '全部'
                  ? 'cb-badge-jade font-semibold'
                  : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366] hover:text-[#1B2C2E]'
              }`}
            >
              全部 <span className="font-mono text-[11px]">({nodes.length})</span>
            </button>
            {protoCounts.map(([proto, cnt]) => (
              <button
                key={proto}
                type="button"
                onClick={() => setProtoFilter(proto)}
                className={`px-2.5 py-1 rounded-lg border text-[12px] font-mono transition-colors ${
                  effectiveProto === proto
                    ? 'cb-badge-jade font-semibold'
                    : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366] hover:text-[#1B2C2E]'
                }`}
              >
                {proto} <span className="text-[11px]">({cnt})</span>
              </button>
            ))}

            <div className="ml-auto flex items-center gap-1.5 flex-wrap">
              {filteredNodes.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds((prev) => {
                      const allSel = filteredNodes.every((n) => prev.has(n.id));
                      const next = new Set(prev);
                      if (allSel) filteredNodes.forEach((n) => next.delete(n.id));
                      else filteredNodes.forEach((n) => next.add(n.id));
                      return next;
                    })
                  }
                  className="h-7 px-2 rounded-md text-[12px] font-medium text-[#0F766E] hover:bg-[#D4E8E5]"
                >
                  {filteredNodes.every((n) => selectedIds.has(n.id))
                    ? '取消全选'
                    : '全选当前'}
                </button>
              )}

              {!testingLatency && failedFilteredNodes.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowCleanTimeout(true)}
                  className="h-7 px-2 rounded-md text-[12px] font-medium text-[#AA303B] hover:bg-[#F4DFE0]"
                >
                  清理超时 ({failedFilteredNodes.length})
                </button>
              )}

              {domainNodes.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    void onConvertDomainToIp(domainNodes.map((n) => n.id))
                  }
                  className="h-7 px-2.5 rounded-md border border-[#C4D2D0] bg-[#F3F6F6] hover:bg-[#E8EEED] text-[12px] font-medium text-[#1B2C2E] inline-flex items-center gap-1"
                >
                  <Globe className="w-3 h-3 text-[#0F766E]" />
                  <span>转IP ({domainNodes.length})</span>
                </button>
              )}

              {restorableNodes.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    void onRestoreDomain(restorableNodes.map((n) => n.id))
                  }
                  className="h-7 px-2.5 rounded-md border border-[#C4D2D0] bg-[#F3F6F6] hover:bg-[#E8EEED] text-[12px] font-medium text-[#215878] inline-flex items-center gap-1"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>恢复域名 ({restorableNodes.length})</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Draggable Tag Filter Pills */}
        {orderedTagsWithCount.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => setTagFilter('全部')}
              className={`px-2.5 py-1 rounded-lg border text-[12px] transition-colors ${
                effectiveTag === '全部'
                  ? 'cb-badge-jade font-semibold'
                  : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366] hover:text-[#1B2C2E]'
              }`}
            >
              全部标签
            </button>
            <DndContext
              sensors={tagSensors}
              collisionDetection={closestCenter}
              onDragEnd={handleTagDragEnd}
            >
              <SortableContext
                items={existingTagList}
                strategy={horizontalListSortingStrategy}
              >
                {orderedTagsWithCount.map(({ tag, count }) => (
                  <SortableTagChip
                    key={tag}
                    tag={tag}
                    count={count}
                    selected={effectiveTag === tag}
                    onSelect={() => setTagFilter(tag)}
                  />
                ))}
              </SortableContext>
            </DndContext>
          </div>
        )}
      </div>

      {/* Node Table */}
      {nodes.length === 0 ? (
        <div className="cb-card p-10 text-center space-y-3">
          <div className="text-[14px] font-semibold text-[#1B2C2E]">
            节点库为空
          </div>
          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => {
                setImportTab('paste');
                setImportOpen(true);
              }}
              className="h-9 px-4 cb-btn-primary text-[13px] font-medium inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>导入节点</span>
            </button>
            <button
              type="button"
              onClick={() => setSubModalTarget({ open: true, sub: null })}
              className="h-9 px-4 cb-btn-secondary text-[13px] font-medium inline-flex items-center gap-1.5"
            >
              <CloudDownload className="w-4 h-4 text-[#0F766E]" />
              <span>添加外部订阅</span>
            </button>
          </div>
        </div>
      ) : filteredNodes.length === 0 ? (
        <div className="cb-card p-8 text-center text-[13px] text-[#4C6366]">
          无匹配节点
        </div>
      ) : (
        <div className={selectedNodes.length > 0 ? 'pb-16 space-y-2' : 'space-y-2'}>
          <NodeTable
            nodes={filteredNodes.slice(0, visibleLimit)}
            canReorder={canReorderRows}
            selectedIds={selectedIds}
            latencies={latencies}
            onToggleSelect={toggleSelect}
            onReorderNodes={async (ids) => {
              await onReorderNodes(ids);
            }}
            onRenameNode={onRenameNode}
            onTestNodes={async (list, mode) => {
              await onTestNodes(list, mode);
            }}
            onCopyIp={(ip) => void copyEgressIp(ip)}
            onConvertToIp={async (ids) => {
              await onConvertDomainToIp(ids);
            }}
            onRestoreDomain={async (ids) => {
              await onRestoreDomain(ids);
            }}
            onBindRelay={(node) => setRelayTargetNodes([node])}
            onEditNode={(node) => setEditingNode(node)}
            onCopyUri={async (node) => {
              await handleCopyUris([node]);
            }}
            onDeleteNode={async (id) => {
              await onDeleteNodes([id]);
            }}
          />

          {filteredNodes.length > visibleLimit && (
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setVisibleLimit((v) => v + PAGE_STEP)}
                className="flex-1 h-9 cb-btn-secondary text-[12.5px] font-medium text-[#0F766E]"
              >
                加载更多（{visibleLimit} / {filteredNodes.length}）
              </button>
              <button
                type="button"
                onClick={() => setVisibleLimit(filteredNodes.length)}
                className="h-9 px-4 cb-btn-secondary text-[12.5px] font-medium"
              >
                显示全部
              </button>
            </div>
          )}
        </div>
      )}

      {/* Sticky Bottom Batch Action Bar */}
      {selectedNodes.length > 0 && (
        <div className="sticky bottom-3 z-20 bg-[#F3F6F6] border border-[#0F766E] shadow-lg rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <span className="text-[13px] font-semibold text-[#1B2C2E] tabular-nums">
              已选 {selectedNodes.length} 个
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-[12px] text-[#4C6366] hover:text-[#1B2C2E]"
            >
              清空
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopyUris(selectedNodes)}
              className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium"
            >
              导出 URI
            </button>
            <button
              type="button"
              onClick={() => setShowBatchTag(true)}
              className="h-7 px-2.5 rounded-lg cb-badge-jade text-[12px] font-medium"
            >
              批量标签
            </button>
            <button
              type="button"
              onClick={() => setShowBatchRename(true)}
              className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium"
            >
              批量改名
            </button>
            {selectedDomainIds.length > 0 && (
              <button
                type="button"
                onClick={() => void onConvertDomainToIp(selectedDomainIds)}
                className="h-7 px-2.5 rounded-lg cb-badge-emerald text-[12px] font-medium"
              >
                转IP ({selectedDomainIds.length})
              </button>
            )}
            {selectedRestorableIds.length > 0 && (
              <button
                type="button"
                onClick={() => void onRestoreDomain(selectedRestorableIds)}
                className="h-7 px-2.5 rounded-lg cb-badge-ice text-[12px] font-medium"
              >
                恢复域名 ({selectedRestorableIds.length})
              </button>
            )}
            <button
              type="button"
              onClick={() => setRelayTargetNodes(selectedNodes)}
              className="h-7 px-2.5 rounded-lg cb-badge-amber text-[12px] font-medium"
            >
              绑中转
            </button>
            <button
              type="button"
              onClick={async () => {
                const ids = selectedNodes.map((n) => n.id);
                const ok = await onDeleteNodes(ids);
                if (ok) setSelectedIds(new Set());
              }}
              className="h-7 px-2.5 rounded-lg cb-badge-rose text-[12px] font-medium"
            >
              删除
            </button>
          </div>
        </div>
      )}

      {/* Modals */}
      {editingNode && (
        <EditNodeModal
          node={editingNode}
          entryCandidates={entryCandidates}
          latency={latencies[editingNode.id]}
          onTestLatency={() => void onTestNodes([editingNode])}
          onTestSpeed={() => void onTestNodes([editingNode], 'full')}
          onCopyUri={() => void handleCopyUris([editingNode])}
          onConvertToIp={async (ip) => {
            const ok = await onConvertDomainToIp([editingNode.id], ip);
            if (ok) setEditingNode(null);
          }}
          onRestoreToDomain={async () => {
            const ok = await onRestoreDomain([editingNode.id]);
            if (ok) setEditingNode(null);
          }}
          onClose={() => setEditingNode(null)}
          onSave={onUpdateNode}
        />
      )}

      {relayTargetNodes && (
        <BindRelayModal
          selectedNodes={relayTargetNodes}
          entryCandidates={entryCandidates}
          onClose={() => setRelayTargetNodes(null)}
          onConfirm={(entry) =>
            onBatchBindRelay(
              relayTargetNodes.map((n) => n.id),
              entry,
            )
          }
        />
      )}

      {showBatchTag && (
        <BatchTagModal
          count={selectedNodes.length}
          existingTags={existingTagList}
          onClose={() => setShowBatchTag(false)}
          onConfirm={(tags, mode) =>
            onBatchTagNodes(
              selectedNodes.map((n) => n.id),
              tags,
              mode,
            )
          }
        />
      )}

      {showBatchRename && (
        <BatchRenameModal
          count={selectedNodes.length}
          onClose={() => setShowBatchRename(false)}
          onConfirm={(prefix, findText, replaceText) =>
            onBatchRenameNodes(
              selectedNodes.map((n) => n.id),
              prefix,
              findText,
              replaceText,
            )
          }
        />
      )}

      {subModalTarget.open && (
        <ExternalSubModal
          initial={subModalTarget.sub}
          onClose={() => setSubModalTarget({ open: false, sub: null })}
          onSave={onUpsertExternalSub}
        />
      )}

      {deletingSub && (
        <ModalShell
          title="删除外部订阅"
          onClose={() => setDeletingSub(null)}
          maxWidthClass="max-w-sm"
          footer={
            <>
              <button
                type="button"
                onClick={() => setDeletingSub(null)}
                className="h-9 px-4 cb-btn-ghost text-[13px] font-medium"
              >
                取消
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = deletingSub;
                  setDeletingSub(null);
                  await onDeleteExternalSub(target.id, deleteSubRemoveNodes);
                }}
                className="h-9 px-4 rounded-lg bg-[#AA303B] text-white text-[13px] font-medium"
              >
                删除
              </button>
            </>
          }
        >
          <div className="space-y-3">
            <div className="text-[13px] text-[#1B2C2E]">
              确定删除订阅「{deletingSub.name}」？
            </div>
            <label className="flex items-center justify-between px-3 py-2 cb-panel cursor-pointer">
              <span className="text-[12.5px] text-[#1B2C2E]">同时删除该订阅节点</span>
              <input
                type="checkbox"
                checked={deleteSubRemoveNodes}
                onChange={(e) => setDeleteSubRemoveNodes(e.target.checked)}
                className="accent-[#0F766E]"
              />
            </label>
          </div>
        </ModalShell>
      )}

      {showCleanTimeout && (
        <ModalShell
          title="清理超时节点"
          onClose={() => setShowCleanTimeout(false)}
          maxWidthClass="max-w-sm"
          footer={
            <>
              <button
                type="button"
                onClick={() => setShowCleanTimeout(false)}
                className="h-9 px-4 cb-btn-ghost text-[13px] font-medium"
              >
                取消
              </button>
              <button
                type="button"
                onClick={async () => {
                  const ids = failedFilteredNodes.map((n) => n.id);
                  setShowCleanTimeout(false);
                  await onDeleteNodes(ids);
                }}
                className="h-9 px-4 rounded-lg bg-[#AA303B] text-white text-[13px] font-medium"
              >
                清理 ({failedFilteredNodes.length})
              </button>
            </>
          }
        >
          <div className="text-[13px] text-[#1B2C2E]">
            确定从节点库移除 {failedFilteredNodes.length} 个超时节点？
          </div>
        </ModalShell>
      )}
    </div>
  );
};
