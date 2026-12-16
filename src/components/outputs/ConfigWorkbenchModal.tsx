import React, { useEffect, useMemo, useState } from 'react';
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
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  GripVertical,
  Loader2,
  Plus,
  QrCode,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { api, formatError } from '../../api';
import {
  formatHostPort,
  shortId,
  type ConfigTemplate,
  type LatencyState,
  type NodeSelectionMode,
  type OutputSubscription,
  type ProxyGroupEntry,
  type ProxyNode,
  type RuleEntry,
  type WorkspaceSnapshot,
} from '../../types';
import { getSubscriptionOrigin } from '../../platform';
import { copyToClipboard } from '../../utils/clipboard';
import { shortErrorLabel } from '../common/SpeedtestBar';
import { GroupItemModal } from '../groups/GroupItemModal';
import {
  CustomRulesModal,
  CUSTOM_RULE_ID_PREFIX,
  ensureCustomRuleId,
} from './CustomRulesModal';
import { OutputQrModal } from './OutputModals';
import {
  BUILTIN_POLICIES,
  StepAssignBoard,
  dedupeProxies,
} from './StepAssignBoard';

function matchRegexOrSubstr(pattern: string, text: string): boolean {
  const p = pattern.trim();
  if (!p) return true;
  try {
    return new RegExp(p, 'i').test(text);
  } catch {
    return text.toLowerCase().includes(p.toLowerCase());
  }
}

function resolveEligibleNodesFromDraft(
  mode: NodeSelectionMode,
  selectedTags: string[],
  selectedNodeIds: string[],
  allNodes: ProxyNode[],
): ProxyNode[] {
  if (mode === 'all') return [...allNodes];
  if (mode === 'tags') {
    const tagSet = new Set(selectedTags.map((t) => t.trim()).filter(Boolean));
    return tagSet.size === 0
      ? []
      : allNodes.filter((n) => n.tags.some((t) => tagSet.has(t.trim())));
  }
  const idSet = new Set(selectedNodeIds.map((s) => s.trim()).filter(Boolean));
  return allNodes.filter((n) => idSet.has(n.id) || idSet.has(n.name));
}

function expandInitialTemplateGroups(
  tpl: ConfigTemplate | undefined,
  eligibleNodes: ProxyNode[],
): ProxyGroupEntry[] {
  if (!tpl || tpl.proxyGroups.length === 0) return [];
  const eligibleNames = new Set(eligibleNodes.map((n) => n.name));
  const groupNames = new Set(tpl.proxyGroups.map((g) => g.name));

  return tpl.proxyGroups.map((g) => {
    const members: string[] = [];
    for (const m of g.proxies) {
      const clean = m.trim();
      if (!clean || clean === g.name) continue;
      if (
        BUILTIN_POLICIES.has(clean) ||
        groupNames.has(clean) ||
        eligibleNames.has(clean)
      ) {
        members.push(clean);
      }
    }
    const hasFilter = g.filterRegex.trim().length > 0;
    if (g.includeAllNodes || hasFilter) {
      for (const n of eligibleNodes) {
        if (hasFilter && !matchRegexOrSubstr(g.filterRegex, n.name)) continue;
        if (g.excludeRegex.trim() && matchRegexOrSubstr(g.excludeRegex, n.name)) {
          continue;
        }
        members.push(n.name);
      }
    }
    return {
      ...g,
      proxies: dedupeProxies(members, g.name),
    };
  });
}

function ruleDedupKey(r: RuleEntry): string {
  return `${r.type.trim().toUpperCase()},${r.payload.trim()},${r.target.trim()},${r.noResolve ? '1' : '0'}`;
}

function SortableSelectedGroupItem({
  group,
  onEdit,
  onRemove,
}: {
  group: ProxyGroupEntry;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: group.id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.55 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-2 px-2.5 py-2 rounded-lg bg-[#F3F6F6] border border-[#C4D2D0] hover:border-[#A6B9B6] group"
    >
      <span
        {...attributes}
        {...listeners}
        className="cursor-grab active:cursor-grabbing text-[#6F8588] hover:text-[#1B2C2E] shrink-0"
      >
        <GripVertical className="w-3.5 h-3.5" />
      </span>
      <button
        type="button"
        onClick={onEdit}
        className="flex-1 min-w-0 text-left text-[13px] font-medium text-[#1B2C2E] hover:text-[#0F766E] truncate"
      >
        {group.name}
      </button>
      <span className="px-1.5 py-0.5 rounded bg-[#DCE5E4] text-[10.5px] font-mono text-[#4C6366] shrink-0">
        {group.type}
      </span>
      <button
        type="button"
        onClick={onEdit}
        title="编辑"
        className="h-6 w-6 rounded inline-flex items-center justify-center text-[#6F8588] hover:text-[#0F766E] hover:bg-[#D4E8E5] shrink-0"
      >
        <Edit3 className="w-3 h-3" />
      </button>
      <button
        type="button"
        onClick={onRemove}
        title="移除"
        className="h-6 w-6 rounded inline-flex items-center justify-center text-[#6F8588] hover:text-[#AA303B] hover:bg-[#F4DFE0] shrink-0"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

const NODE_PICK_GRID =
  'grid grid-cols-[18px_62px_minmax(140px,1.35fr)_92px_minmax(150px,1fr)_82px] items-center gap-2.5';

export interface ConfigWorkbenchModalProps {
  initial?: OutputSubscription | null;
  initialStep?: 0 | 1 | 2 | 3;
  snapshot: WorkspaceSnapshot;
  latencies: Record<string, LatencyState>;
  onSave: (output: OutputSubscription, isCreate: boolean) => Promise<boolean>;
  onToggleSubServer: (running: boolean, port?: number) => Promise<number | null>;
  onOpenClashImport: (subUrl: string) => Promise<void>;
  onClose: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export const ConfigWorkbenchModal: React.FC<ConfigWorkbenchModalProps> = ({
  initial,
  initialStep = 0,
  snapshot,
  latencies,
  onSave,
  onToggleSubServer,
  onOpenClashImport,
  onClose,
  onNotify,
}) => {
  const isCreate = !initial;
  const [step, setStep] = useState<0 | 1 | 2 | 3>(initialStep);
  const [draftId] = useState(() => initial?.id ?? shortId());
  const [createdSaved, setCreatedSaved] = useState(!isCreate);

  const [name, setName] = useState(initial?.name ?? '新配置');
  const [alias, setAlias] = useState(initial?.alias ?? '');
  const [templateId, setTemplateId] = useState(
    initial?.templateId || snapshot.templates[0]?.id || '',
  );
  const [nodeSelectionMode, setNodeSelectionMode] = useState<NodeSelectionMode>(
    initial?.nodeSelectionMode ?? 'manual',
  );
  const [selectedTags, setSelectedTags] = useState<string[]>(
    initial?.selectedTags ?? [],
  );
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>(
    initial?.selectedNodeIds ?? [],
  );

  const initialEligible = useMemo(
    () =>
      resolveEligibleNodesFromDraft(
        initial?.nodeSelectionMode ?? 'manual',
        initial?.selectedTags ?? [],
        initial?.selectedNodeIds ?? [],
        snapshot.nodes,
      ),
    [initial, snapshot.nodes],
  );

  const [selectedGroups, setSelectedGroups] = useState<ProxyGroupEntry[]>(() => {
    if (!initial) return [];
    if (initial.groupMode === 'board' && initial.customGroups.length > 0) {
      return initial.customGroups.map((g) => ({
        ...g,
        proxies: dedupeProxies(g.proxies, g.name),
      }));
    }
    const tpl =
      snapshot.templates.find((t) => t.id === initial.templateId) ??
      snapshot.templates[0];
    return expandInitialTemplateGroups(tpl, initialEligible);
  });

  const [extraRules, setExtraRules] = useState<RuleEntry[]>(
    initial?.extraRules ?? [],
  );
  const [overrideBaseYaml, setOverrideBaseYaml] = useState(
    initial?.overrideBaseYaml ?? '',
  );
  const [overrideOpen, setOverrideOpen] = useState(
    Boolean(initial?.overrideBaseYaml?.trim()),
  );

  // Step 0 filters
  const [groupSourceFilter, setGroupSourceFilter] = useState('ALL');
  const [groupSearch, setGroupSearch] = useState('');

  // Step 1 filters
  const [nodeSearch, setNodeSearch] = useState('');
  const [nodeProtoFilter, setNodeProtoFilter] = useState('全部');
  const [nodeTagFilter, setNodeTagFilter] = useState('全部');
  const [onlyConnected, setOnlyConnected] = useState(false);

  // Group item modal (shared for Step 0 & Step 2)
  const [editingGroup, setEditingGroup] = useState<{
    group: ProxyGroupEntry | null;
    isNew: boolean;
  } | null>(null);
  const [customRulesOpen, setCustomRulesOpen] = useState(false);

  // Step 3 live YAML preview
  const [previewYaml, setPreviewYaml] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [qrOpen, setQrOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const selectedSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const eligibleNodes = useMemo(
    () =>
      resolveEligibleNodesFromDraft(
        nodeSelectionMode,
        selectedTags,
        selectedNodeIds,
        snapshot.nodes,
      ),
    [nodeSelectionMode, selectedTags, selectedNodeIds, snapshot.nodes],
  );

  // Prune any deselected node names out of selectedGroups whenever eligibleNodes changes
  useEffect(() => {
    const allNodeNames = new Set(snapshot.nodes.map((n) => n.name));
    const eligibleNames = new Set(eligibleNodes.map((n) => n.name));
    setSelectedGroups((prev) => {
      const groupNames = new Set(prev.map((g) => g.name));
      let changed = false;
      const next = prev.map((g) => {
        const kept = g.proxies.filter((m) => {
          if (BUILTIN_POLICIES.has(m) || groupNames.has(m)) return true;
          if (allNodeNames.has(m)) return eligibleNames.has(m);
          return true;
        });
        if (kept.length !== g.proxies.length) {
          changed = true;
          return { ...g, proxies: kept };
        }
        return g;
      });
      return changed ? next : prev;
    });
  }, [eligibleNodes, snapshot.nodes]);

  const buildDraftOutput = (): OutputSubscription => {
    const now = Date.now();
    return {
      id: draftId,
      name: name.trim() || '新配置',
      alias: alias.trim().replace(/\.(ya?ml)$/i, ''),
      templateId,
      nodeSelectionMode,
      selectedTags,
      selectedNodeIds,
      groupMode: 'board',
      customGroups: selectedGroups.map((g) => ({
        ...g,
        proxies: dedupeProxies(g.proxies, g.name),
      })),
      overrideBaseYaml,
      extraRules,
      createdAt: initial?.createdAt ?? now,
      updatedAt: now,
    };
  };

  const persistDraft = async (closeAfter: boolean): Promise<boolean> => {
    if (saving) return false;
    if (!name.trim()) {
      onNotify('请填写配置名称', true);
      return false;
    }
    setSaving(true);
    try {
      const draft = buildDraftOutput();
      const ok = await onSave(draft, !createdSaved);
      if (ok) {
        setCreatedSaved(true);
        onNotify('配置已保存');
        if (closeAfter) onClose();
      }
      return ok;
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void persistDraft(false);
      } else if (
        e.key === 'Escape' &&
        !editingGroup &&
        !customRulesOpen &&
        !qrOpen &&
        !saving
      ) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Fetch live compiled preview whenever entering Step 3
  const refreshLivePreview = async () => {
    setPreviewLoading(true);
    setPreviewError('');
    try {
      const yaml = await api.previewCompiledOutput(buildDraftOutput());
      setPreviewYaml(yaml);
    } catch (err) {
      setPreviewError(formatError(err));
    } finally {
      setPreviewLoading(false);
    }
  };

  useEffect(() => {
    if (step === 3) {
      void refreshLivePreview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const allTemplateRuleKeys = useMemo(() => {
    const set = new Set<string>();
    for (const tpl of snapshot.templates) {
      for (const r of tpl.rules) set.add(ruleDedupKey(r));
    }
    return set;
  }, [snapshot.templates]);

  const isCustomRule = (r: RuleEntry) =>
    r.id.startsWith(CUSTOM_RULE_ID_PREFIX) ||
    !allTemplateRuleKeys.has(ruleDedupKey(r));

  const customRules = useMemo(
    () => extraRules.filter(isCustomRule),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [extraRules, allTemplateRuleKeys],
  );

  const handleChangeCustomRules = (nextCustom: RuleEntry[]) => {
    const normalized = nextCustom.map((r) => ({
      ...r,
      id: ensureCustomRuleId(r.id),
    }));
    setExtraRules((prev) => {
      const donorOnly = prev.filter((r) => !isCustomRule(r));
      return [...normalized, ...donorOnly];
    });
  };

  // Step 0: Pool aggregation
  const selectedGroupNames = useMemo(
    () => new Set(selectedGroups.map((g) => g.name)),
    [selectedGroups],
  );

  const poolGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    const list: Array<{
      key: string;
      tpl: ConfigTemplate;
      group: ProxyGroupEntry;
      ruleCount: number;
    }> = [];
    for (const tpl of snapshot.templates) {
      if (groupSourceFilter !== 'ALL' && tpl.id !== groupSourceFilter) continue;
      for (const group of tpl.proxyGroups) {
        if (q) {
          const hay = `${group.name} ${group.type} ${tpl.name}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        const ruleCount = tpl.rules.filter(
          (r) => r.enabled && r.target === group.name,
        ).length;
        list.push({
          key: `${tpl.id}::${group.id}`,
          tpl,
          group,
          ruleCount,
        });
      }
    }
    return list;
  }, [snapshot.templates, groupSourceFilter, groupSearch]);

  const allPoolGroupNames = useMemo(() => {
    const set = new Set<string>();
    for (const tpl of snapshot.templates) {
      for (const g of tpl.proxyGroups) set.add(g.name);
    }
    for (const g of selectedGroups) set.add(g.name);
    return set;
  }, [snapshot.templates, selectedGroups]);

  const addPoolGroup = (tpl: ConfigTemplate, poolGroup: ProxyGroupEntry) => {
    if (selectedGroupNames.has(poolGroup.name)) return;
    if (selectedGroups.length === 0) {
      setTemplateId(tpl.id);
    }
    const eligibleNames = new Set(eligibleNodes.map((n) => n.name));
    const members: string[] = [];
    for (const m of poolGroup.proxies) {
      const clean = m.trim();
      if (!clean || clean === poolGroup.name) continue;
      if (
        BUILTIN_POLICIES.has(clean) ||
        allPoolGroupNames.has(clean) ||
        eligibleNames.has(clean)
      ) {
        members.push(clean);
      }
    }
    if (poolGroup.includeAllNodes || poolGroup.filterRegex.trim()) {
      for (const n of eligibleNodes) {
        if (
          poolGroup.filterRegex.trim() &&
          !matchRegexOrSubstr(poolGroup.filterRegex, n.name)
        ) {
          continue;
        }
        if (
          poolGroup.excludeRegex.trim() &&
          matchRegexOrSubstr(poolGroup.excludeRegex, n.name)
        ) {
          continue;
        }
        members.push(n.name);
      }
    }

    const cloned: ProxyGroupEntry = {
      ...poolGroup,
      id: shortId(),
      proxies: dedupeProxies(members, poolGroup.name),
    };
    setSelectedGroups((prev) => [...prev, cloned]);

    // Pull matching rules from donor template into extraRules
    const matchingRules = tpl.rules.filter(
      (r) => r.enabled && r.target === poolGroup.name,
    );
    if (matchingRules.length > 0) {
      setExtraRules((prev) => {
        const seen = new Set(prev.map(ruleDedupKey));
        const next = [...prev];
        for (const r of matchingRules) {
          const k = ruleDedupKey(r);
          if (!seen.has(k)) {
            seen.add(k);
            next.push({ ...r, id: shortId() });
          }
        }
        return next;
      });
    }
  };

  const removeSelectedGroup = (group: ProxyGroupEntry) => {
    setSelectedGroups((prev) =>
      prev
        .filter((g) => g.id !== group.id)
        .map((g) => ({
          ...g,
          proxies: g.proxies.filter((m) => m !== group.name),
          dialerProxyGroup:
            g.dialerProxyGroup === group.name ? null : g.dialerProxyGroup,
        })),
    );
    setExtraRules((prev) =>
      prev.filter((r) => isCustomRule(r) || r.target !== group.name),
    );
  };

  const togglePoolGroup = (tpl: ConfigTemplate, group: ProxyGroupEntry) => {
    const existing = selectedGroups.find((g) => g.name === group.name);
    if (existing) {
      removeSelectedGroup(existing);
    } else {
      addPoolGroup(tpl, group);
    }
  };

  const handleSelectAllFromFilter = () => {
    for (const item of poolGroups) {
      if (!selectedGroupNames.has(item.group.name)) {
        addPoolGroup(item.tpl, item.group);
      }
    }
  };

  const handleSelectedDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = selectedGroups.findIndex((g) => g.id === active.id);
    const newIdx = selectedGroups.findIndex((g) => g.id === over.id);
    if (oldIdx >= 0 && newIdx >= 0) {
      setSelectedGroups((prev) => arrayMove(prev, oldIdx, newIdx));
    }
  };

  const handleSaveGroupModal = (saved: ProxyGroupEntry): boolean => {
    if (!editingGroup) return false;
    if (editingGroup.isNew) {
      if (selectedGroups.some((g) => g.name === saved.name)) {
        onNotify('已存在同名策略组', true);
        return false;
      }
      setSelectedGroups((prev) => [...prev, saved]);
      return true;
    }
    const orig = editingGroup.group!;
    if (
      selectedGroups.some((g) => g.id !== orig.id && g.name === saved.name)
    ) {
      onNotify('已存在同名策略组', true);
      return false;
    }
    const renamed = orig.name !== saved.name;
    setSelectedGroups((prev) =>
      prev.map((g) => {
        if (g.id === orig.id) return saved;
        if (!renamed) return g;
        return {
          ...g,
          proxies: dedupeProxies(
            g.proxies.map((m) => (m === orig.name ? saved.name : m)),
            g.name,
          ),
          dialerProxyGroup:
            g.dialerProxyGroup === orig.name ? saved.name : g.dialerProxyGroup,
        };
      }),
    );
    if (renamed) {
      setExtraRules((prev) =>
        prev.map((r) =>
          r.target === orig.name ? { ...r, target: saved.name } : r,
        ),
      );
    }
    return true;
  };

  // Step 1: Node Pool helpers
  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of snapshot.nodes) {
      for (const t of n.tags) {
        const clean = t.trim();
        if (clean) map.set(clean, (map.get(clean) ?? 0) + 1);
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [snapshot.nodes]);

  const nodeProtocols = useMemo(() => {
    const set = new Set<string>();
    for (const n of snapshot.nodes) set.add(n.type.toUpperCase());
    return ['全部', ...Array.from(set).sort()];
  }, [snapshot.nodes]);

  const filteredPoolNodes = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    return snapshot.nodes.filter((n) => {
      if (nodeProtoFilter !== '全部' && n.type.toUpperCase() !== nodeProtoFilter) {
        return false;
      }
      if (nodeTagFilter !== '全部' && !n.tags.includes(nodeTagFilter)) {
        return false;
      }
      if (onlyConnected) {
        const st = latencies[n.id];
        if (!st || st.testing || typeof st.latencyMs !== 'number') return false;
      }
      if (q) {
        const hay = `${n.name} ${n.server} ${n.type} ${n.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    snapshot.nodes,
    nodeProtoFilter,
    nodeTagFilter,
    onlyConnected,
    latencies,
    nodeSearch,
  ]);

  const effectivePort = snapshot.subPort || snapshot.settings.subPort || 17890;
  const subUrl = `${getSubscriptionOrigin(effectivePort)}/sub/${encodeURIComponent(
    (alias || draftId).trim(),
  )}.yaml`;

  const primaryTpl = snapshot.templates.find((t) => t.id === templateId);
  const effectiveRuleCount = useMemo(() => {
    const seen = new Set<string>();
    const overridePayloads = new Set<string>();
    let nonMatchCount = 0;
    let hasMatch = false;

    for (const r of extraRules) {
      if (!r.enabled) continue;
      const t = r.type.trim().toUpperCase();
      if (t === 'MATCH') {
        hasMatch = true;
        continue;
      }
      const p = r.payload.trim();
      if (p) overridePayloads.add(`${t}::${p}`);
      if (seen.add(ruleDedupKey(r)).size > nonMatchCount) {
        nonMatchCount = seen.size;
      }
    }

    for (const r of primaryTpl?.rules ?? []) {
      if (!r.enabled) continue;
      const t = r.type.trim().toUpperCase();
      if (t === 'MATCH') {
        hasMatch = true;
        continue;
      }
      const p = r.payload.trim();
      if (p && overridePayloads.has(`${t}::${p}`)) continue;
      if (seen.add(ruleDedupKey(r)).size > nonMatchCount) {
        nonMatchCount = seen.size;
      }
    }

    return nonMatchCount + (hasMatch || nonMatchCount === 0 ? 1 : 0);
  }, [extraRules, primaryTpl]);

  const previewLines = previewYaml ? previewYaml.split('\n').length : 0;
  const previewBytes = new Blob([previewYaml]).size;
  const previewSizeLabel =
    previewBytes >= 1024
      ? `${(previewBytes / 1024).toFixed(1)} KB`
      : `${previewBytes} B`;

  const handleCopySubUrl = async () => {
    if (!createdSaved) {
      const ok = await persistDraft(false);
      if (!ok) return;
    }
    try {
      await copyToClipboard(subUrl);
      onNotify('订阅链接已复制');
    } catch {
      onNotify('复制失败', true);
    }
  };

  const handleOpenClash = async () => {
    const ok = await persistDraft(false);
    if (!ok) return;
    if (!snapshot.subServerRunning) {
      const bound = await onToggleSubServer(true);
      if (!bound) return;
    }
    await onOpenClashImport(subUrl);
  };

  const handleDownloadYaml = () => {
    if (!previewYaml) return;
    const stem = (alias || name || 'configbox').trim();
    const blob = new Blob([previewYaml], { type: 'text/yaml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${stem}.yaml`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onNotify(`已下载 ${stem}.yaml`);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1B2C2E]/28 backdrop-blur-[2px] flex items-center justify-center p-3"
      onMouseDown={(e) => {
        if (
          e.target === e.currentTarget &&
          !saving &&
          !editingGroup &&
          !customRulesOpen &&
          !qrOpen
        ) {
          onClose();
        }
      }}
    >
      <div className="w-[96vw] max-w-[1440px] h-[90vh] bg-[#E3EAE9] border border-[#C4D2D0] rounded-2xl shadow-xl flex flex-col overflow-hidden">
        {/* Top Bar with 4 Guided Steps */}
        <div className="h-[56px] shrink-0 px-4 bg-[#F3F6F6] border-b border-[#C4D2D0] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-[15px] font-semibold text-[#1B2C2E] truncate max-w-[180px]">
              {name.trim() || '新建配置'}
            </span>

            <div className="inline-flex p-1 rounded-xl bg-[#DCE5E4] border border-[#C4D2D0] gap-1">
              {(
                [
                  { idx: 0 as const, label: `1. 选策略组 (${selectedGroups.length})` },
                  { idx: 1 as const, label: `2. 选节点 (${eligibleNodes.length})` },
                  { idx: 2 as const, label: '3. 配节点' },
                  { idx: 3 as const, label: '4. 最终配置' },
                ]
              ).map((item) => {
                const active = step === item.idx;
                return (
                  <button
                    key={item.idx}
                    type="button"
                    onClick={() => setStep(item.idx)}
                    className={`px-3 py-1 rounded-lg text-[12.5px] font-medium transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54] font-semibold'
                        : 'text-[#4C6366] hover:text-[#1B2C2E]'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium"
            >
              关闭
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void persistDraft(true)}
              className="h-8 px-3.5 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? '保存中...' : '保存配置'}</span>
            </button>
          </div>
        </div>

        {/* Step 0: 1. 选策略组 */}
        {step === 0 && (
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* Left: Strategy Group Pool */}
            <div className="flex-1 min-w-0 flex flex-col overflow-hidden p-4 gap-3">
              <div className="cb-card px-3.5 py-2.5 space-y-2 shrink-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="relative flex-1 min-w-[180px] max-w-[280px]">
                    <Search className="w-3.5 h-3.5 text-[#6F8588] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={groupSearch}
                      onChange={(e) => setGroupSearch(e.target.value)}
                      placeholder="搜索策略组"
                      className="cb-input w-full h-8 pl-8 pr-2.5 text-[12.5px]"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSelectAllFromFilter}
                      className="h-8 px-3 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[#0F766E]" />
                      <span>全选当前</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCustomRulesOpen(true)}
                      className={`h-8 px-3 text-[12px] font-medium inline-flex items-center gap-1 rounded-lg border transition-colors ${
                        customRules.length > 0
                          ? 'cb-badge-jade hover:bg-[#C6E0DC]'
                          : 'cb-btn-secondary'
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5 text-[#0F766E]" />
                      <span>
                        自定义规则
                        {customRules.length > 0 ? ` (${customRules.length})` : ''}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setEditingGroup({ group: null, isNew: true })
                      }
                      className="h-8 px-3 cb-btn-primary text-[12px] font-medium inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>自定义策略组</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setGroupSourceFilter('ALL')}
                    className={`h-6 px-2.5 rounded-md border text-[11.5px] font-medium transition-colors ${
                      groupSourceFilter === 'ALL'
                        ? 'cb-badge-jade font-semibold'
                        : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366]'
                    }`}
                  >
                    全部来源
                  </button>
                  {snapshot.templates.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setGroupSourceFilter(t.id)}
                      className={`h-6 px-2.5 rounded-md border text-[11.5px] font-medium transition-colors ${
                        groupSourceFilter === t.id
                          ? 'cb-badge-jade font-semibold'
                          : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366]'
                      }`}
                    >
                      {t.name} ({t.proxyGroups.length})
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-2 content-start">
                {poolGroups.map(({ key, tpl, group, ruleCount }) => {
                  const picked = selectedGroupNames.has(group.name);
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => togglePoolGroup(tpl, group)}
                      className={`px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors ${
                        picked
                          ? 'bg-[#D4E8E5]/75 border-[#0F766E]'
                          : 'bg-[#F3F6F6] border-[#C4D2D0] hover:border-[#A6B9B6]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[13.5px] font-semibold text-[#1B2C2E] truncate">
                            {group.name}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-[#DCE5E4] text-[10.5px] font-mono text-[#4C6366] shrink-0">
                            {group.type}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 mt-1 text-[11px] text-[#6F8588]">
                          <span>{tpl.name}</span>
                          {ruleCount > 0 && <span>· {ruleCount} 条规则</span>}
                        </div>
                      </div>
                      <span
                        className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 ${
                          picked
                            ? 'bg-[#0F766E] border-[#0F766E] text-white'
                            : 'bg-[#F3F6F6] border-[#A6B9B6]'
                        }`}
                      >
                        {picked && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right: ONLY Selected Groups */}
            <aside className="w-[340px] shrink-0 bg-[#F3F6F6] border-l border-[#C4D2D0] flex flex-col overflow-hidden">
              <div className="px-4 py-3 border-b border-[#C4D2D0] flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#1B2C2E]">
                  已选策略组 ({selectedGroups.length})
                </span>
                {selectedGroups.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedGroups([]);
                      setExtraRules((prev) => prev.filter((r) => isCustomRule(r)));
                    }}
                    className="text-[12px] text-[#6F8588] hover:text-[#AA303B]"
                  >
                    清空
                  </button>
                )}
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1.5 bg-[#E8EEED]">
                {selectedGroups.length === 0 ? (
                  <div className="py-12 text-center text-[12.5px] text-[#6F8588]">
                    点击左侧选择需要的策略组
                  </div>
                ) : (
                  <DndContext
                    sensors={selectedSensors}
                    collisionDetection={closestCenter}
                    onDragEnd={handleSelectedDragEnd}
                  >
                    <SortableContext
                      items={selectedGroups.map((g) => g.id)}
                      strategy={verticalListSortingStrategy}
                    >
                      {selectedGroups.map((g) => (
                        <SortableSelectedGroupItem
                          key={g.id}
                          group={g}
                          onEdit={() =>
                            setEditingGroup({ group: g, isNew: false })
                          }
                          onRemove={() => removeSelectedGroup(g)}
                        />
                      ))}
                    </SortableContext>
                  </DndContext>
                )}
              </div>
            </aside>
          </div>
        )}

        {/* Step 1: 2. 选节点 */}
        {step === 1 && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden p-4 gap-3">
            <div className="cb-card px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="inline-flex p-1 rounded-xl bg-[#DCE5E4] border border-[#C4D2D0]">
                {(
                  [
                    { key: 'all', label: `全部节点 (${snapshot.nodes.length})` },
                    { key: 'tags', label: '按标签' },
                    { key: 'manual', label: '手动勾选' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setNodeSelectionMode(item.key)}
                    className={`px-3.5 py-1 rounded-lg text-[12.5px] font-medium transition-colors ${
                      nodeSelectionMode === item.key
                        ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54] font-semibold'
                        : 'text-[#4C6366] hover:text-[#1B2C2E]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <span className="text-[13px] font-semibold text-[#0B5A54]">
                已选 {eligibleNodes.length} 个节点
              </span>
            </div>

            {nodeSelectionMode === 'all' && (
              <div className="cb-card p-6 text-center text-[13.5px] text-[#4C6366]">
                当前已包含节点库全部 {snapshot.nodes.length} 个节点，进入下一步即可为已选策略组分配节点。
              </div>
            )}

            {nodeSelectionMode === 'tags' && (
              <div className="cb-card p-4 overflow-y-auto flex-1">
                {tagCounts.length === 0 ? (
                  <div className="py-10 text-center text-[13px] text-[#6F8588]">
                    暂无节点标签
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
                    {tagCounts.map(([tag, cnt]) => {
                      const checked = selectedTags.includes(tag);
                      return (
                        <label
                          key={tag}
                          className={`flex items-center justify-between px-3 py-2.5 rounded-xl border cursor-pointer transition-colors ${
                            checked
                              ? 'bg-[#D4E8E5]/70 border-[#0F766E] text-[#0B5A54]'
                              : 'bg-[#E8EEED] border-[#C4D2D0] text-[#1B2C2E]'
                          }`}
                        >
                          <span className="inline-flex items-center gap-2 text-[13px] font-medium truncate">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelectedTags((prev) =>
                                  prev.includes(tag)
                                    ? prev.filter((t) => t !== tag)
                                    : [...prev, tag],
                                )
                              }
                              className="w-4 h-4 accent-[#0F766E]"
                            />
                            <span className="truncate">{tag}</span>
                          </span>
                          <span className="font-mono text-[12px] text-[#6F8588]">
                            {cnt}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {nodeSelectionMode === 'manual' && (
              <div className="flex-1 min-h-0 flex flex-col gap-2.5 overflow-hidden">
                <div className="cb-card px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
                  <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
                    <div className="relative flex-1 min-w-[180px] max-w-[260px]">
                      <Search className="w-3.5 h-3.5 text-[#6F8588] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={nodeSearch}
                        onChange={(e) => setNodeSearch(e.target.value)}
                        placeholder="搜索节点"
                        className="cb-input w-full h-8 pl-8 pr-2.5 text-[12.5px]"
                      />
                    </div>
                    <select
                      value={nodeProtoFilter}
                      onChange={(e) => setNodeProtoFilter(e.target.value)}
                      className="cb-input h-8 px-2 text-[12px]"
                    >
                      {nodeProtocols.map((p) => (
                        <option key={p} value={p}>
                          {p === '全部' ? '全部协议' : p}
                        </option>
                      ))}
                    </select>
                    <select
                      value={nodeTagFilter}
                      onChange={(e) => setNodeTagFilter(e.target.value)}
                      className="cb-input h-8 px-2 text-[12px]"
                    >
                      <option value="全部">全部标签</option>
                      {tagCounts.map(([t]) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setOnlyConnected((v) => !v)}
                      className={`h-8 px-2.5 rounded-lg border text-[12px] font-medium transition-colors ${
                        onlyConnected
                          ? 'cb-badge-emerald font-semibold'
                          : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366]'
                      }`}
                    >
                      仅已连通
                    </button>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const next = new Set(selectedNodeIds);
                        for (const n of filteredPoolNodes) next.add(n.id);
                        setSelectedNodeIds(Array.from(next));
                      }}
                      className="h-8 px-3 cb-btn-secondary text-[12px] font-medium"
                    >
                      全选当前 ({filteredPoolNodes.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedNodeIds([])}
                      className="h-8 px-3 cb-btn-secondary text-[12px] font-medium"
                    >
                      清空
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto space-y-1">
                  {filteredPoolNodes.map((n) => {
                    const checked =
                      selectedNodeIds.includes(n.id) ||
                      selectedNodeIds.includes(n.name);
                    return (
                      <label
                        key={n.id}
                        className={`${NODE_PICK_GRID} px-3 py-2 rounded-xl border cursor-pointer transition-colors ${
                          checked
                            ? 'bg-[#D4E8E5]/65 border-[#0F766E]'
                            : 'bg-[#F3F6F6] border-[#C4D2D0] hover:border-[#A6B9B6]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedNodeIds((prev) =>
                              checked
                                ? prev.filter((id) => id !== n.id && id !== n.name)
                                : [...prev, n.id],
                            )
                          }
                          className="w-4 h-4 accent-[#0F766E]"
                        />
                        <span className="px-1.5 py-0.5 rounded bg-[#DCE5E4] text-center font-mono text-[10.5px] font-semibold text-[#4C6366] uppercase truncate">
                          {n.type}
                        </span>
                        <span className="text-[13px] font-medium text-[#1B2C2E] truncate">
                          {n.name}
                        </span>
                        <span className="text-[11.5px] text-[#4C6366] truncate">
                          {n.tags[0] || ''}
                        </span>
                        <span className="font-mono text-[11.5px] text-[#6F8588] truncate">
                          {formatHostPort(n.server, n.port)}
                        </span>
                        <div className="flex justify-end">
                          {(() => {
                            const st = latencies[n.id];
                            if (!st) return null;
                            if (typeof st.latencyMs === 'number') {
                              const ms = st.latencyMs;
                              const cls =
                                ms < 150
                                  ? 'cb-badge-emerald'
                                  : ms < 400
                                    ? 'cb-badge-amber'
                                    : 'cb-badge-rose';
                              return (
                                <span
                                  className={`px-2 py-0.5 rounded-md font-mono tabular-nums text-[11.5px] font-medium ${cls}`}
                                >
                                  {ms}ms
                                </span>
                              );
                            }
                            if (st.error) {
                              return (
                                <span className="px-2 py-0.5 rounded-md font-mono text-[11.5px] font-medium cb-badge-rose">
                                  {shortErrorLabel(st.error)}
                                </span>
                              );
                            }
                            return null;
                          })()}
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Step 2: 3. 配节点 */}
        {step === 2 && (
          <StepAssignBoard
            selectedGroups={selectedGroups}
            selectedNodes={eligibleNodes}
            onChangeGroups={setSelectedGroups}
            onRemoveGroup={removeSelectedGroup}
            onEditGroup={(g) => setEditingGroup({ group: g, isNew: false })}
            onAddGroup={() => setEditingGroup({ group: null, isNew: true })}
            onNotify={onNotify}
          />
        )}

        {/* Step 3: 4. 最终配置 */}
        {step === 3 && (
          <div className="flex-1 min-h-0 flex overflow-hidden p-4 gap-4">
            <div className="w-[340px] shrink-0 cb-card p-4 flex flex-col gap-3.5 overflow-y-auto">
              <div>
                <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
                  配置名称
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="cb-input w-full h-9 px-3 text-[13px]"
                />
              </div>

              <div>
                <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
                  路径别名
                </label>
                <input
                  type="text"
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                  placeholder={`默认 ${draftId}`}
                  className="cb-input w-full h-9 px-3 font-mono text-[12.5px]"
                />
              </div>

              <div className="cb-panel p-3 text-[12.5px] text-[#4C6366] space-y-1">
                <div className="flex justify-between">
                  <span>已选策略组</span>
                  <span className="font-mono font-semibold text-[#1B2C2E]">
                    {selectedGroups.length}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>已选节点</span>
                  <span className="font-mono font-semibold text-[#1B2C2E]">
                    {eligibleNodes.length}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>分流规则</span>
                  <span className="font-mono font-semibold text-[#1B2C2E]">
                    {effectiveRuleCount}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setCustomRulesOpen(true)}
                  className="w-full flex justify-between items-center text-left hover:text-[#0F766E] transition-colors"
                >
                  <span>自定义规则</span>
                  <span className="font-mono font-semibold text-[#0F766E]">
                    {customRules.length} ›
                  </span>
                </button>
              </div>

              <div className="cb-panel p-3 space-y-2">
                <button
                  type="button"
                  onClick={() => setOverrideOpen((v) => !v)}
                  className="w-full flex items-center justify-between text-[12.5px] font-medium text-[#4C6366] hover:text-[#1B2C2E]"
                >
                  <span>覆盖基础 YAML</span>
                  {overrideOpen ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </button>
                {overrideOpen && (
                  <textarea
                    rows={5}
                    value={overrideBaseYaml}
                    onChange={(e) => setOverrideBaseYaml(e.target.value)}
                    placeholder={'mixed-port: 7890\nallow-lan: true'}
                    className="cb-input w-full p-2 font-mono text-[11.5px] leading-relaxed"
                  />
                )}
              </div>

              <div className="mt-auto space-y-2 pt-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void persistDraft(false)}
                  className="w-full h-9 cb-btn-primary text-[13px] font-medium inline-flex items-center justify-center gap-1.5"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? '保存中...' : '保存配置'}</span>
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopySubUrl()}
                    className="h-8 cb-btn-secondary text-[12px] font-medium inline-flex items-center justify-center gap-1"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>复制链接</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!createdSaved) {
                        const ok = await persistDraft(false);
                        if (!ok) return;
                      }
                      setQrOpen(true);
                    }}
                    className="h-8 cb-btn-secondary text-[12px] font-medium inline-flex items-center justify-center gap-1"
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    <span>二维码</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOpenClash()}
                    className="h-8 cb-btn-secondary text-[12px] font-medium inline-flex items-center justify-center gap-1"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-[#0F766E]" />
                    <span>导入 Clash</span>
                  </button>
                  <button
                    type="button"
                    disabled={!previewYaml}
                    onClick={handleDownloadYaml}
                    className="h-8 cb-btn-secondary text-[12px] font-medium inline-flex items-center justify-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>下载 .yaml</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Right: Live Compiled YAML */}
            <div className="flex-1 min-w-0 cb-card p-4 flex flex-col overflow-hidden">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#C4D2D0] shrink-0">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[#1B2C2E]">
                  <span>YAML 预览</span>
                  {!previewLoading && previewYaml && (
                    <span className="font-mono text-[11.5px] font-normal text-[#6F8588]">
                      {previewLines} 行 · {previewSizeLabel}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={previewLoading}
                    onClick={() => void refreshLivePreview()}
                    className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${previewLoading ? 'animate-spin' : ''}`}
                    />
                    <span>刷新</span>
                  </button>
                  <button
                    type="button"
                    disabled={!previewYaml}
                    onClick={async () => {
                      try {
                        await copyToClipboard(previewYaml);
                        onNotify('YAML 已复制');
                      } catch {
                        onNotify('复制失败', true);
                      }
                    }}
                    className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>复制 YAML</span>
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 mt-3 overflow-auto">
                {previewLoading ? (
                  <div className="h-full flex items-center justify-center gap-2 text-[13px] text-[#4C6366]">
                    <Loader2 className="w-4 h-4 animate-spin text-[#0F766E]" />
                    <span>生成中...</span>
                  </div>
                ) : previewError ? (
                  <div className="cb-panel p-4 text-[13px] text-[#AA303B]">
                    {previewError}
                  </div>
                ) : (
                  <pre className="cb-panel p-3.5 font-mono text-[12px] text-[#1B2C2E] leading-relaxed select-all whitespace-pre overflow-x-auto">
                    {previewYaml}
                  </pre>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Footer Step Navigation */}
        <div className="h-[52px] shrink-0 px-4 bg-[#F3F6F6] border-t border-[#C4D2D0] flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={step === 0}
            onClick={() => setStep((s) => (s > 0 ? ((s - 1) as 0 | 1 | 2 | 3) : s))}
            className="h-8 px-3.5 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1 disabled:opacity-40"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>上一步</span>
          </button>

          <div className="flex items-center gap-2">
            {step < 3 ? (
              <button
                type="button"
                onClick={() =>
                  setStep((s) => (s < 3 ? ((s + 1) as 0 | 1 | 2 | 3) : s))
                }
                className="h-8 px-4 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1"
              >
                <span>下一步</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => void persistDraft(true)}
                className="h-8 px-4 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                <span>保存并关闭</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Group Editor Modal */}
      {editingGroup && (
        <GroupItemModal
          initial={editingGroup.group}
          otherGroupNames={selectedGroups
            .filter(
              (g) => editingGroup.isNew || g.id !== editingGroup.group?.id,
            )
            .map((g) => g.name)}
          nodeNames={eligibleNodes.map((n) => n.name)}
          onSave={handleSaveGroupModal}
          onClose={() => setEditingGroup(null)}
        />
      )}

      {/* Custom Rules Modal */}
      {customRulesOpen && (
        <CustomRulesModal
          rules={customRules}
          groupNames={selectedGroups.map((g) => g.name)}
          onChange={handleChangeCustomRules}
          onClose={() => {
            setCustomRulesOpen(false);
            if (step === 3) {
              void refreshLivePreview();
            }
          }}
          onNotify={onNotify}
        />
      )}

      {/* QR Modal */}
      {qrOpen && (
        <OutputQrModal
          outputName={name.trim() || '新配置'}
          subUrl={subUrl}
          subServerRunning={snapshot.subServerRunning}
          onStartServer={async () => {
            await onToggleSubServer(true);
          }}
          onOpenClash={() => handleOpenClash()}
          onClose={() => setQrOpen(false)}
          onNotify={onNotify}
        />
      )}
    </div>
  );
};
