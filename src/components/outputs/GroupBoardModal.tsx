import React, { useEffect, useMemo, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Check,
  Edit3,
  Globe,
  GripVertical,
  Layers,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  shortId,
  type ConfigTemplate,
  type OutputSubscription,
  type ProxyGroupEntry,
  type ProxyNode,
} from '../../types';
import { ModalShell } from '../common/ModalShell';

const BUILTIN_POLICIES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS']);

const GROUP_TYPES = [
  { key: 'select', label: '手动选择' },
  { key: 'url-test', label: '自动测速' },
  { key: 'fallback', label: '故障转移' },
  { key: 'load-balance', label: '负载均衡' },
  { key: 'smart', label: '智能选择' },
] as const;

const PROBE_TYPES = new Set(['url-test', 'fallback', 'load-balance', 'smart']);
const QUICK_EMOJIS = ['🚀', '♻️', '🇭🇰', '🇹🇼', '🇯🇵', '🇸🇬', '🇺🇸', '🏠', '🤖'];

const REGION_PRESETS: Array<{ name: string; keywords: string[] }> = [
  { name: '🇭🇰 香港', keywords: ['香港', 'hk', 'hong kong', 'hongkong', 'hkg'] },
  { name: '🇯🇵 日本', keywords: ['日本', 'jp', 'japan', 'tokyo', 'osaka', 'tyo'] },
  { name: '🇸🇬 新加坡', keywords: ['新加坡', 'sg', 'singapore', 'sgp', '狮城'] },
  {
    name: '🇺🇸 美国',
    keywords: [
      '美国',
      'us',
      'usa',
      'united states',
      'america',
      'los angeles',
      'san jose',
      'seattle',
      'new york',
      'chicago',
    ],
  },
  { name: '🇹🇼 台湾', keywords: ['台湾', 'tw', 'taiwan', 'taipei'] },
  { name: '🇰🇷 韩国', keywords: ['韩国', 'kr', 'korea', 'seoul'] },
  {
    name: '🇪🇺 欧洲',
    keywords: [
      '英国',
      'uk',
      'london',
      '德国',
      'de',
      'frankfurt',
      '法国',
      'fr',
      'paris',
      '荷兰',
      'nl',
      'amsterdam',
      '欧洲',
      'eu',
    ],
  },
];

function dedupeProxies(list: string[], selfName?: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const clean = raw.trim();
    if (!clean || (selfName && clean === selfName) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function matchRegexOrSubstr(pattern: string, text: string): boolean {
  const p = pattern.trim();
  if (!p) return true;
  try {
    return new RegExp(p, 'i').test(text);
  } catch {
    return text.toLowerCase().includes(p.toLowerCase());
  }
}

function resolveEligibleNodes(
  output: OutputSubscription,
  allNodes: ProxyNode[],
): ProxyNode[] {
  let picked: ProxyNode[];
  if (output.nodeSelectionMode === 'all') {
    picked = [...allNodes];
  } else if (output.nodeSelectionMode === 'tags') {
    const tagSet = new Set(output.selectedTags.map((t) => t.trim()).filter(Boolean));
    picked =
      tagSet.size === 0
        ? []
        : allNodes.filter((n) => n.tags.some((t) => tagSet.has(t.trim())));
  } else {
    const idSet = new Set(output.selectedNodeIds.map((s) => s.trim()).filter(Boolean));
    picked = allNodes.filter((n) => idSet.has(n.id) || idSet.has(n.name));
  }

  if (output.groupMode === 'board' && output.customGroups.length > 0) {
    const presentNames = new Set(picked.map((n) => n.name));
    const groupNames = new Set(output.customGroups.map((g) => g.name));
    const byName = new Map(allNodes.map((n) => [n.name, n] as const));
    for (const g of output.customGroups) {
      for (const m of g.proxies) {
        const clean = m.trim();
        if (
          !groupNames.has(clean) &&
          !BUILTIN_POLICIES.has(clean) &&
          !presentNames.has(clean)
        ) {
          const found = byName.get(clean);
          if (found) {
            presentNames.add(found.name);
            picked.push(found);
          }
        }
      }
    }
  }
  return picked;
}

function expandGroupsFromTemplate(
  template: ConfigTemplate | undefined,
  eligibleNodes: ProxyNode[],
): ProxyGroupEntry[] {
  const tplGroups = template?.proxyGroups ?? [];
  if (tplGroups.length === 0) {
    const nodeNames = eligibleNodes.map((n) => n.name);
    return [
      {
        id: shortId(),
        name: '🚀 节点选择',
        type: 'select',
        proxies: dedupeProxies(['♻️ 自动测速', ...nodeNames, 'DIRECT'], '🚀 节点选择'),
        url: null,
        interval: null,
        rawYaml: '',
        enabled: true,
        includeAllNodes: true,
        filterRegex: '',
        excludeRegex: '',
        dialerProxyGroup: null,
      },
      {
        id: shortId(),
        name: '♻️ 自动测速',
        type: 'url-test',
        proxies: dedupeProxies(nodeNames, '♻️ 自动测速'),
        url: 'https://www.gstatic.com/generate_204',
        interval: 300,
        rawYaml: '',
        enabled: true,
        includeAllNodes: true,
        filterRegex: '',
        excludeRegex: '',
        dialerProxyGroup: null,
      },
    ];
  }

  const eligibleNames = new Set(eligibleNodes.map((n) => n.name));
  const groupNames = new Set(tplGroups.map((g) => g.name));

  return tplGroups.map((g) => {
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

function buildRegionGroups(eligibleNodes: ProxyNode[]): ProxyGroupEntry[] {
  const groups: ProxyGroupEntry[] = [];
  for (const preset of REGION_PRESETS) {
    const matched = eligibleNodes
      .filter((n) => {
        const lower = n.name.toLowerCase();
        return preset.keywords.some((kw) => lower.includes(kw));
      })
      .map((n) => n.name);
    if (matched.length > 0) {
      groups.push({
        id: shortId(),
        name: preset.name,
        type: 'url-test',
        proxies: dedupeProxies(matched, preset.name),
        url: 'https://www.gstatic.com/generate_204',
        interval: 300,
        rawYaml: '',
        enabled: true,
        includeAllNodes: false,
        filterRegex: '',
        excludeRegex: '',
        dialerProxyGroup: null,
      });
    }
  }
  return groups;
}

const kanbanCollision: CollisionDetection = (args) => {
  const pointerHits = pointerWithin(args);
  if (pointerHits.length > 0) return pointerHits;
  return rectIntersection(args);
};

interface DraggablePoolNodeProps {
  node: ProxyNode;
  usageCount: number;
  groups: ProxyGroupEntry[];
  onQuickAdd: (groupId: string, proxyName: string) => void;
}

const DraggablePoolNode: React.FC<DraggablePoolNodeProps> = ({
  node,
  usageCount,
  groups,
  onQuickAdd,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `avail::${node.id}`,
    data: { kind: 'avail', node },
  });

  return (
    <div
      ref={setNodeRef}
      className={`group relative rounded-lg border px-2 py-1.5 transition-colors bg-white ${
        isDragging
          ? 'opacity-45 border-[#0F766E]'
          : 'border-[#DCE7E5] hover:border-[#BCD1CE]'
      }`}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <span
          {...attributes}
          {...listeners}
          className="cursor-grab active:cursor-grabbing text-[#7F979A] hover:text-[#132628] shrink-0"
          title="拖拽到右侧策略组"
        >
          <GripVertical className="w-3.5 h-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-medium text-[#132628] truncate">
            {node.name}
          </div>
          <div className="flex items-center gap-1 mt-0.5">
            <span className="px-1.5 py-[1px] rounded bg-[#EDF4F3] text-[10px] font-mono font-medium text-[#4C6467] uppercase">
              {node.type}
            </span>
            {node.tags[0] && (
              <span className="px-1.5 py-[1px] rounded bg-[#E4F3F0] text-[10px] font-medium text-[#0D615A] truncate max-w-[110px]">
                {node.tags[0]}
              </span>
            )}
            {usageCount > 0 && (
              <span className="ml-auto text-[10.5px] font-mono font-semibold text-[#0F766E]">
                ×{usageCount}
              </span>
            )}
          </div>
        </div>
        {groups.length > 0 && (
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            title="加入策略组"
            className="h-6 w-6 rounded-md inline-flex items-center justify-center text-[#7F979A] hover:text-[#0F766E] hover:bg-[#E4F3F0] shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {menuOpen && groups.length > 0 && (
        <div
          className="mt-1.5 pt-1.5 border-t border-[#DCE7E5] flex flex-wrap gap-1"
          onMouseLeave={() => setMenuOpen(false)}
        >
          {groups.map((g) => {
            const exists = g.proxies.includes(node.name);
            return (
              <button
                key={g.id}
                type="button"
                disabled={exists}
                onClick={() => {
                  onQuickAdd(g.id, node.name);
                  setMenuOpen(false);
                }}
                className={`px-2 py-0.5 rounded text-[11px] border transition-colors ${
                  exists
                    ? 'bg-[#E4F3F0] border-[#B2DCD5] text-[#0D615A]'
                    : 'bg-[#F7FAFA] border-[#DCE7E5] text-[#4C6467] hover:border-[#0F766E] hover:text-[#0F766E]'
                }`}
              >
                {exists ? '✓ ' : '+ '}
                {g.name}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

function DraggableRefChip({ name, isGroup }: { name: string; isGroup: boolean }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `avail-ref::${encodeURIComponent(name)}`,
    data: { kind: 'avail-ref', name },
  });

  return (
    <span
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11.5px] font-medium cursor-grab active:cursor-grabbing select-none transition-colors ${
        isDragging ? 'opacity-45' : ''
      } ${
        isGroup
          ? 'cb-badge-jade hover:border-[#0F766E]'
          : 'cb-badge-ice hover:border-[#8BB9D6]'
      }`}
    >
      <GripVertical className="w-2.5 h-2.5 opacity-60" />
      <span className="truncate max-w-[130px]">{name}</span>
    </span>
  );
}

interface SortableProxyItemProps {
  groupId: string;
  proxyName: string;
  kindLabel: string;
  kindClass: string;
  onRemove: () => void;
}

const SortableProxyItem: React.FC<SortableProxyItemProps> = ({
  groupId,
  proxyName,
  kindLabel,
  kindClass,
  onRemove,
}) => {
  const itemId = `item::${groupId}::${encodeURIComponent(proxyName)}`;
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: itemId,
    data: { kind: 'item', groupId, proxyName },
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.35 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-[#F7FAFA] border border-[#DCE7E5] hover:border-[#BCD1CE] group"
    >
      <span
        {...attributes}
        {...listeners}
        className="cursor-grab active:cursor-grabbing text-[#7F979A] hover:text-[#132628] shrink-0"
      >
        <GripVertical className="w-3.5 h-3.5" />
      </span>
      <span className={`px-1.5 py-[1px] rounded text-[10px] font-mono shrink-0 ${kindClass}`}>
        {kindLabel}
      </span>
      <span className="text-[12.5px] font-medium text-[#132628] truncate flex-1">
        {proxyName}
      </span>
      <button
        type="button"
        onClick={onRemove}
        title="移出策略组"
        className="h-5 w-5 rounded inline-flex items-center justify-center text-[#7F979A] hover:text-[#B83742] hover:bg-[#FDEFEF] opacity-70 group-hover:opacity-100 shrink-0 transition-colors"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  );
};

interface SortableGroupColumnProps {
  group: ProxyGroupEntry;
  otherGroupNames: string[];
  nodeTypeByName: Map<string, string>;
  onRemoveProxy: (groupId: string, proxyName: string) => void;
  onToggleEnabled: (groupId: string) => void;
  onClearGroup: (groupId: string) => void;
  onEditGroup: (group: ProxyGroupEntry) => void;
  onDeleteGroup: (groupId: string) => void;
}

const SortableGroupColumn: React.FC<SortableGroupColumnProps> = ({
  group,
  otherGroupNames,
  nodeTypeByName,
  onRemoveProxy,
  onToggleEnabled,
  onClearGroup,
  onEditGroup,
  onDeleteGroup,
}) => {
  const {
    attributes,
    listeners,
    setNodeRef: setSortableRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: `col::${group.id}`,
    data: { kind: 'col', groupId: group.id },
  });

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `group-drop::${group.id}`,
    data: { kind: 'group-drop', groupId: group.id },
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.45 : group.enabled ? 1 : 0.62,
  };

  const otherSet = useMemo(() => new Set(otherGroupNames), [otherGroupNames]);
  const itemIds = useMemo(
    () => group.proxies.map((p) => `item::${group.id}::${encodeURIComponent(p)}`),
    [group.id, group.proxies],
  );

  return (
    <div
      ref={setSortableRef}
      style={style}
      className={`cb-card flex flex-col overflow-hidden transition-colors ${
        isOver ? 'border-[#0F766E] ring-2 ring-[#0F766E]/20' : ''
      }`}
    >
      {/* Column Header */}
      <div className="px-3 py-2.5 bg-[#F7FAFA] border-b border-[#DCE7E5] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            {...attributes}
            {...listeners}
            className="cursor-grab active:cursor-grabbing text-[#7F979A] hover:text-[#132628] shrink-0"
            title="拖拽调整策略组顺序"
          >
            <GripVertical className="w-4 h-4" />
          </span>
          <button
            type="button"
            onClick={() => onEditGroup(group)}
            className="text-[13.5px] font-semibold text-[#132628] hover:text-[#0F766E] truncate text-left"
            title="编辑策略组"
          >
            {group.name}
          </button>
          <span className="px-1.5 py-0.5 rounded bg-[#EDF4F3] text-[10.5px] font-mono text-[#4C6467] shrink-0">
            {group.type}
          </span>
          <span className="text-[11px] font-mono text-[#7F979A] tabular-nums shrink-0">
            {group.proxies.length}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onToggleEnabled(group.id)}
            title={group.enabled ? '已启用（点击停用）' : '已停用（点击启用）'}
            className={`px-1.5 py-0.5 rounded text-[11px] font-medium border transition-colors ${
              group.enabled
                ? 'cb-badge-emerald'
                : 'bg-white border-[#DCE7E5] text-[#7F979A]'
            }`}
          >
            {group.enabled ? '启用' : '停用'}
          </button>
          <button
            type="button"
            onClick={() => onEditGroup(group)}
            title="编辑策略组"
            className="h-6 w-6 rounded inline-flex items-center justify-center text-[#4C6467] hover:text-[#0F766E] hover:bg-[#EDF4F3]"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          {group.proxies.length > 0 && (
            <button
              type="button"
              onClick={() => onClearGroup(group.id)}
              title="清空组成员"
              className="h-6 px-1.5 rounded text-[11px] text-[#4C6467] hover:text-[#A15609] hover:bg-[#FCF4E6]"
            >
              清空
            </button>
          )}
          <button
            type="button"
            onClick={() => onDeleteGroup(group.id)}
            title="删除策略组"
            className="h-6 w-6 rounded inline-flex items-center justify-center text-[#7F979A] hover:text-[#B83742] hover:bg-[#FDEFEF]"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {group.dialerProxyGroup && (
        <div className="px-3 py-1 bg-[#E4F3F0]/55 border-b border-[#DCE7E5] text-[11.5px] text-[#0D615A] flex items-center gap-1.5">
          <span className="font-medium">前置:</span>
          <span className="font-mono truncate">{group.dialerProxyGroup}</span>
        </div>
      )}

      {/* Droppable Proxy Members Body */}
      <div
        ref={setDropRef}
        className="p-2 max-h-[380px] min-h-[96px] overflow-y-auto space-y-1 bg-white"
      >
        <SortableContext items={itemIds} strategy={verticalListSortingStrategy}>
          {group.proxies.length === 0 ? (
            <div className="h-[78px] rounded-lg border border-dashed border-[#BCD1CE] bg-[#F7FAFA] flex items-center justify-center text-[12px] text-[#7F979A]">
              拖拽节点到此
            </div>
          ) : (
            group.proxies.map((proxyName) => {
              let kindLabel = 'node';
              let kindClass = 'bg-[#EDF4F3] text-[#4C6467]';
              if (BUILTIN_POLICIES.has(proxyName)) {
                kindLabel = '内置';
                kindClass = 'cb-badge-ice';
              } else if (otherSet.has(proxyName)) {
                kindLabel = '组';
                kindClass = 'cb-badge-jade';
              } else {
                const proto = nodeTypeByName.get(proxyName);
                if (proto) {
                  kindLabel = proto;
                } else {
                  kindLabel = '缺失';
                  kindClass = 'cb-badge-amber';
                }
              }

              return (
                <SortableProxyItem
                  key={`${group.id}::${proxyName}`}
                  groupId={group.id}
                  proxyName={proxyName}
                  kindLabel={kindLabel}
                  kindClass={kindClass}
                  onRemove={() => onRemoveProxy(group.id, proxyName)}
                />
              );
            })
          )}
        </SortableContext>
      </div>
    </div>
  );
};

interface ActiveDragState {
  kind: 'avail' | 'avail-ref' | 'batch-filtered' | 'item' | 'col';
  label: string;
}

export interface GroupBoardModalProps {
  output: OutputSubscription;
  template: ConfigTemplate | undefined;
  allNodes: ProxyNode[];
  onSave: (nextOutput: OutputSubscription) => Promise<boolean>;
  onClose: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export const GroupBoardModal: React.FC<GroupBoardModalProps> = ({
  output,
  template,
  allNodes,
  onSave,
  onClose,
  onNotify,
}) => {
  const eligibleNodes = useMemo(
    () => resolveEligibleNodes(output, allNodes),
    [output, allNodes],
  );

  const [groups, setGroups] = useState<ProxyGroupEntry[]>(() => {
    const initial =
      output.groupMode === 'board' && output.customGroups.length > 0
        ? output.customGroups
        : expandGroupsFromTemplate(template, eligibleNodes);
    return initial.map((g) => ({
      ...g,
      proxies: dedupeProxies(g.proxies, g.name),
    }));
  });

  const [saving, setSaving] = useState(false);

  // Left panel filters
  const [searchQuery, setSearchQuery] = useState('');
  const [protoFilter, setProtoFilter] = useState('全部');
  const [tagFilter, setTagFilter] = useState('全部');
  const [onlyUngrouped, setOnlyUngrouped] = useState(false);

  // Group edit / add dialog
  const [editingGroup, setEditingGroup] = useState<ProxyGroupEntry | null>(null);
  const [isNewGroup, setIsNewGroup] = useState(false);
  const [originalEditName, setOriginalEditName] = useState('');

  // Drag overlay state
  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const { setNodeRef: setPoolDropRef, isOver: isOverPool } = useDroppable({
    id: 'available-pool',
    data: { kind: 'available-pool' },
  });

  const { setNodeRef: setAllGroupsDropRef, isOver: isOverAllGroups } = useDroppable({
    id: 'drop-all-groups',
    data: { kind: 'drop-all-groups' },
  });

  const {
    attributes: batchAttrs,
    listeners: batchListeners,
    setNodeRef: setBatchDragRef,
  } = useDraggable({
    id: 'batch-filtered',
    data: { kind: 'batch-filtered' },
  });

  const nodeTypeByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const n of eligibleNodes) map.set(n.name, n.type);
    for (const n of allNodes) {
      if (!map.has(n.name)) map.set(n.name, n.type);
    }
    return map;
  }, [eligibleNodes, allNodes]);

  const usageCountByName = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of groups) {
      for (const p of g.proxies) {
        map.set(p, (map.get(p) ?? 0) + 1);
      }
    }
    return map;
  }, [groups]);

  const protocols = useMemo(() => {
    const set = new Set<string>();
    for (const n of eligibleNodes) set.add(n.type.toUpperCase());
    return ['全部', ...Array.from(set).sort()];
  }, [eligibleNodes]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const n of eligibleNodes) {
      for (const t of n.tags) if (t.trim()) set.add(t.trim());
    }
    return ['全部', ...Array.from(set).sort()];
  }, [eligibleNodes]);

  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return eligibleNodes.filter((n) => {
      if (protoFilter !== '全部' && n.type.toUpperCase() !== protoFilter) return false;
      if (tagFilter !== '全部' && !n.tags.includes(tagFilter)) return false;
      if (onlyUngrouped && (usageCountByName.get(n.name) ?? 0) > 0) return false;
      if (q) {
        const hay = `${n.name} ${n.server} ${n.type} ${n.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [eligibleNodes, protoFilter, tagFilter, onlyUngrouped, searchQuery, usageCountByName]);

  const handleSaveBoard = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const ok = await onSave({
        ...output,
        groupMode: 'board',
        customGroups: groups.map((g) => ({
          ...g,
          proxies: dedupeProxies(g.proxies, g.name),
        })),
      });
      if (ok) {
        onNotify('策略组编排已保存');
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleFollowTemplate = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const ok = await onSave({
        ...output,
        groupMode: 'auto',
        customGroups: [],
      });
      if (ok) {
        onNotify('已切换为跟随模板');
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveBoard();
      } else if (e.key === 'Escape' && !editingGroup && !saving) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const addNamesToGroup = (groupId: string, names: string[]) => {
    if (names.length === 0) return;
    setGroups((prev) =>
      prev.map((g) => {
        if (g.id !== groupId) return g;
        return {
          ...g,
          proxies: dedupeProxies([...g.proxies, ...names], g.name),
        };
      }),
    );
  };

  const addNamesToAllEnabledGroups = (names: string[]) => {
    if (names.length === 0) return;
    setGroups((prev) =>
      prev.map((g) => {
        if (!g.enabled) return g;
        return {
          ...g,
          proxies: dedupeProxies([...g.proxies, ...names], g.name),
        };
      }),
    );
  };

  const handleRemoveProxy = (groupId: string, proxyName: string) => {
    setGroups((prev) =>
      prev.map((g) =>
        g.id === groupId
          ? { ...g, proxies: g.proxies.filter((p) => p !== proxyName) }
          : g,
      ),
    );
  };

  const handleAutoRegion = () => {
    const regionGroups = buildRegionGroups(eligibleNodes);
    if (regionGroups.length === 0) {
      onNotify('未识别到常见地区节点', true);
      return;
    }
    const regionNames = regionGroups.map((rg) => rg.name);
    setGroups((prev) => {
      const next = prev.map((g) => ({ ...g, proxies: [...g.proxies] }));
      for (const rg of regionGroups) {
        const idx = next.findIndex((g) => g.name === rg.name);
        if (idx >= 0) {
          next[idx] = { ...next[idx], proxies: rg.proxies };
        } else {
          next.push(rg);
        }
      }
      if (next.length > 0) {
        const first = next[0];
        const toPrepend = regionNames.filter((rn) => rn !== first.name);
        next[0] = {
          ...first,
          proxies: dedupeProxies([...toPrepend, ...first.proxies], first.name),
        };
      }
      return next;
    });
    onNotify(`已生成 ${regionGroups.length} 个地区分组`);
  };

  const handleResetFromTemplate = () => {
    const expanded = expandGroupsFromTemplate(template, eligibleNodes);
    setGroups(expanded);
    onNotify('已从模板重置策略组');
  };

  const openAddGroupModal = () => {
    setIsNewGroup(true);
    setOriginalEditName('');
    setEditingGroup({
      id: shortId(),
      name: '',
      type: 'select',
      proxies: [],
      url: 'https://www.gstatic.com/generate_204',
      interval: 300,
      rawYaml: '',
      enabled: true,
      includeAllNodes: false,
      filterRegex: '',
      excludeRegex: '',
      dialerProxyGroup: null,
    });
  };

  const openEditGroupModal = (g: ProxyGroupEntry) => {
    setIsNewGroup(false);
    setOriginalEditName(g.name);
    setEditingGroup({ ...g });
  };

  const saveEditingGroup = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingGroup) return;
    const cleanName = editingGroup.name.trim();
    if (!cleanName) {
      onNotify('策略组名称不能为空', true);
      return;
    }
    if (
      groups.some(
        (g) => g.id !== editingGroup.id && g.name === cleanName,
      )
    ) {
      onNotify('已存在同名策略组', true);
      return;
    }

    const cleanGroup: ProxyGroupEntry = {
      ...editingGroup,
      name: cleanName,
      url: PROBE_TYPES.has(editingGroup.type)
        ? editingGroup.url?.trim() || 'https://www.gstatic.com/generate_204'
        : null,
      interval: PROBE_TYPES.has(editingGroup.type)
        ? Number(editingGroup.interval) || 300
        : null,
      dialerProxyGroup: editingGroup.dialerProxyGroup?.trim() || null,
      proxies: dedupeProxies(editingGroup.proxies, cleanName),
    };

    if (isNewGroup) {
      setGroups((prev) => [...prev, cleanGroup]);
    } else {
      setGroups((prev) =>
        prev.map((g) => {
          if (g.id === cleanGroup.id) return cleanGroup;
          if (originalEditName && originalEditName !== cleanName) {
            return {
              ...g,
              proxies: dedupeProxies(
                g.proxies.map((p) => (p === originalEditName ? cleanName : p)),
                g.name,
              ),
              dialerProxyGroup:
                g.dialerProxyGroup === originalEditName
                  ? cleanName
                  : g.dialerProxyGroup,
            };
          }
          return g;
        }),
      );
    }
    setEditingGroup(null);
  };

  const handleDragStart = (event: DragStartEvent) => {
    const data = event.active.data.current as Record<string, unknown> | undefined;
    const kind = data?.kind as ActiveDragState['kind'] | undefined;
    if (!kind) {
      setActiveDrag(null);
      return;
    }
    if (kind === 'avail') {
      const node = data?.node as ProxyNode;
      setActiveDrag({ kind, label: node.name });
    } else if (kind === 'avail-ref') {
      setActiveDrag({ kind, label: String(data?.name ?? '') });
    } else if (kind === 'batch-filtered') {
      setActiveDrag({
        kind,
        label: `当前筛选 (${filteredNodes.length} 个节点)`,
      });
    } else if (kind === 'item') {
      setActiveDrag({ kind, label: String(data?.proxyName ?? '') });
    } else if (kind === 'col') {
      const g = groups.find((x) => x.id === data?.groupId);
      setActiveDrag({ kind, label: g?.name ?? '策略组' });
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDrag(null);
    const { active, over } = event;
    if (!over) return;

    const activeData = active.data.current as Record<string, unknown> | undefined;
    const overData = over.data.current as Record<string, unknown> | undefined;
    const activeKind = activeData?.kind as string | undefined;
    const overKind = overData?.kind as string | undefined;

    if (!activeKind) return;

    const resolveTargetGroupId = (): string | null => {
      if (
        overKind === 'group-drop' ||
        overKind === 'col' ||
        overKind === 'item'
      ) {
        return String(overData?.groupId ?? '');
      }
      return null;
    };

    // 1. Reorder group columns
    if (activeKind === 'col') {
      const srcId = String(activeData?.groupId ?? '');
      const dstId = resolveTargetGroupId();
      if (!dstId || srcId === dstId) return;
      setGroups((prev) => {
        const oldIdx = prev.findIndex((g) => g.id === srcId);
        const newIdx = prev.findIndex((g) => g.id === dstId);
        if (oldIdx < 0 || newIdx < 0) return prev;
        return arrayMove(prev, oldIdx, newIdx);
      });
      return;
    }

    // 2. Drop from left pool (single node or policy/group ref)
    if (activeKind === 'avail' || activeKind === 'avail-ref') {
      const name =
        activeKind === 'avail'
          ? (activeData?.node as ProxyNode).name
          : String(activeData?.name ?? '');
      if (!name) return;

      if (overKind === 'drop-all-groups') {
        addNamesToAllEnabledGroups([name]);
        return;
      }
      const targetGroupId = resolveTargetGroupId();
      if (targetGroupId) {
        addNamesToGroup(targetGroupId, [name]);
      }
      return;
    }

    // 3. Batch drop filtered nodes
    if (activeKind === 'batch-filtered') {
      const names = filteredNodes.map((n) => n.name);
      if (names.length === 0) return;
      if (overKind === 'drop-all-groups') {
        addNamesToAllEnabledGroups(names);
        return;
      }
      const targetGroupId = resolveTargetGroupId();
      if (targetGroupId) {
        addNamesToGroup(targetGroupId, names);
      }
      return;
    }

    // 4. Move or reorder item from an existing group
    if (activeKind === 'item') {
      const srcGroupId = String(activeData?.groupId ?? '');
      const proxyName = String(activeData?.proxyName ?? '');
      if (!srcGroupId || !proxyName) return;

      if (overKind === 'available-pool') {
        handleRemoveProxy(srcGroupId, proxyName);
        return;
      }

      const dstGroupId = resolveTargetGroupId();
      if (!dstGroupId) return;

      if (srcGroupId === dstGroupId) {
        const dstProxy =
          overKind === 'item' ? String(overData?.proxyName ?? '') : null;
        if (!dstProxy || dstProxy === proxyName) return;
        setGroups((prev) =>
          prev.map((g) => {
            if (g.id !== srcGroupId) return g;
            const oldIdx = g.proxies.indexOf(proxyName);
            const newIdx = g.proxies.indexOf(dstProxy);
            if (oldIdx < 0 || newIdx < 0) return g;
            return { ...g, proxies: arrayMove(g.proxies, oldIdx, newIdx) };
          }),
        );
      } else {
        setGroups((prev) =>
          prev.map((g) => {
            if (g.id === srcGroupId) {
              return {
                ...g,
                proxies: g.proxies.filter((p) => p !== proxyName),
              };
            }
            if (g.id === dstGroupId) {
              const dstProxy =
                overKind === 'item' ? String(overData?.proxyName ?? '') : null;
              const cleaned = g.proxies.filter((p) => p !== proxyName);
              if (proxyName === g.name) return g;
              if (dstProxy) {
                const idx = cleaned.indexOf(dstProxy);
                if (idx >= 0) {
                  cleaned.splice(idx, 0, proxyName);
                  return { ...g, proxies: cleaned };
                }
              }
              return { ...g, proxies: [...cleaned, proxyName] };
            }
            return g;
          }),
        );
      }
    }
  };

  const isDraggingPoolOrBatch =
    activeDrag?.kind === 'avail' ||
    activeDrag?.kind === 'avail-ref' ||
    activeDrag?.kind === 'batch-filtered';

  const groupColumnIds = useMemo(
    () => groups.map((g) => `col::${g.id}`),
    [groups],
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-[#132628]/28 backdrop-blur-[2px] flex items-center justify-center p-3"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving && !editingGroup) onClose();
      }}
    >
      <div className="w-[96vw] max-w-[1440px] h-[90vh] bg-[#F3F8F7] border border-[#DCE7E5] rounded-2xl shadow-xl flex flex-col overflow-hidden">
        {/* Top Bar */}
        <div className="h-[54px] shrink-0 px-4 bg-white border-b border-[#DCE7E5] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Layers className="w-4 h-4 text-[#0F766E] shrink-0" />
            <span className="text-[15px] font-semibold text-[#132628] truncate">
              {output.name}
            </span>
            <span
              className={`px-2 py-0.5 rounded-md text-[11px] font-medium ${
                output.groupMode === 'board'
                  ? 'cb-badge-jade'
                  : 'cb-badge-ice'
              }`}
            >
              {output.groupMode === 'board' ? '手动编排' : '跟随模板'}
            </span>
            <span className="text-[12px] text-[#7F979A] font-mono tabular-nums shrink-0">
              {groups.length} 组 · {eligibleNodes.length} 节点
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={openAddGroupModal}
              className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5 text-[#0F766E]" />
              <span>添加策略组</span>
            </button>
            <button
              type="button"
              onClick={handleAutoRegion}
              className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1"
            >
              <Globe className="w-3.5 h-3.5 text-[#0F766E]" />
              <span>按地区分组</span>
            </button>
            <button
              type="button"
              onClick={handleResetFromTemplate}
              className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>从模板重置</span>
            </button>
            {output.groupMode === 'board' && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleFollowTemplate()}
                className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium inline-flex items-center gap-1"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#246082]" />
                <span>跟随模板</span>
              </button>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="h-8 px-3 cb-btn-secondary text-[12.5px] font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveBoard()}
              className="h-8 px-3.5 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? '保存中...' : '保存'}</span>
            </button>
          </div>
        </div>

        {/* Two-Pane Kanban Workspace */}
        <DndContext
          sensors={sensors}
          collisionDetection={kanbanCollision}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
        >
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* Left Fixed Available Pool Column */}
            <aside
              ref={setPoolDropRef}
              className={`w-[300px] shrink-0 bg-white border-r flex flex-col overflow-hidden transition-colors ${
                isOverPool
                  ? 'border-[#0F766E] bg-[#E4F3F0]/35'
                  : 'border-[#DCE7E5]'
              }`}
            >
              <div className="p-3 border-b border-[#DCE7E5] space-y-2 shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[#132628]">
                    可用节点 ({filteredNodes.length}/{eligibleNodes.length})
                  </span>
                  {filteredNodes.length > 0 && (
                    <span
                      ref={setBatchDragRef}
                      {...batchAttrs}
                      {...batchListeners}
                      className="px-2 py-1 rounded-md cb-badge-jade text-[11px] font-medium cursor-grab active:cursor-grabbing inline-flex items-center gap-1 select-none"
                      title="拖拽到右侧任意策略组批量加入当前筛选节点"
                    >
                      <GripVertical className="w-3 h-3" />
                      <span>拖入筛选 ({filteredNodes.length})</span>
                    </span>
                  )}
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#7F979A] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索节点"
                    className="cb-input w-full h-8 pl-8 pr-2.5 text-[12.5px]"
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  <select
                    value={protoFilter}
                    onChange={(e) => setProtoFilter(e.target.value)}
                    className="cb-input h-7 px-1.5 text-[11.5px] flex-1 min-w-0"
                  >
                    {protocols.map((p) => (
                      <option key={p} value={p}>
                        {p === '全部' ? '全部协议' : p}
                      </option>
                    ))}
                  </select>
                  <select
                    value={tagFilter}
                    onChange={(e) => setTagFilter(e.target.value)}
                    className="cb-input h-7 px-1.5 text-[11.5px] flex-1 min-w-0"
                  >
                    {allTags.map((t) => (
                      <option key={t} value={t}>
                        {t === '全部' ? '全部标签' : t}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => setOnlyUngrouped((v) => !v)}
                    className={`h-7 px-2 rounded-md border text-[11.5px] font-medium shrink-0 transition-colors ${
                      onlyUngrouped
                        ? 'cb-badge-jade'
                        : 'bg-[#F7FAFA] border-[#DCE7E5] text-[#4C6467] hover:text-[#132628]'
                    }`}
                  >
                    未分组
                  </button>
                </div>

                {/* Built-in policies & Group Refs */}
                <div className="pt-1 flex flex-wrap gap-1">
                  <DraggableRefChip name="DIRECT" isGroup={false} />
                  <DraggableRefChip name="REJECT" isGroup={false} />
                  {groups.map((g) => (
                    <DraggableRefChip key={g.id} name={g.name} isGroup={true} />
                  ))}
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1.5 bg-[#F7FAFA]">
                {filteredNodes.length === 0 ? (
                  <div className="py-10 text-center text-[12.5px] text-[#7F979A]">
                    暂无匹配节点
                  </div>
                ) : (
                  filteredNodes.map((node) => (
                    <DraggablePoolNode
                      key={node.id}
                      node={node}
                      usageCount={usageCountByName.get(node.name) ?? 0}
                      groups={groups}
                      onQuickAdd={(groupId, proxyName) =>
                        addNamesToGroup(groupId, [proxyName])
                      }
                    />
                  ))
                )}
              </div>
            </aside>

            {/* Right Multi-Column Kanban */}
            <section className="flex-1 min-w-0 overflow-y-auto p-4 space-y-3">
              {isDraggingPoolOrBatch && (
                <div
                  ref={setAllGroupsDropRef}
                  className={`h-11 rounded-xl border-2 border-dashed flex items-center justify-center text-[13px] font-medium transition-colors ${
                    isOverAllGroups
                      ? 'bg-[#E4F3F0] border-[#0F766E] text-[#0D615A]'
                      : 'bg-white/80 border-[#B2DCD5] text-[#4C6467]'
                  }`}
                >
                  拖到此处：加入全部启用策略组
                </div>
              )}

              {groups.length === 0 ? (
                <div className="cb-card p-10 text-center space-y-3">
                  <div className="text-[13.5px] text-[#4C6467]">暂无策略组</div>
                  <button
                    type="button"
                    onClick={openAddGroupModal}
                    className="h-8 px-4 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>添加策略组</span>
                  </button>
                </div>
              ) : (
                <SortableContext items={groupColumnIds} strategy={rectSortingStrategy}>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5 items-start">
                    {groups.map((group) => (
                      <SortableGroupColumn
                        key={group.id}
                        group={group}
                        otherGroupNames={groups
                          .filter((x) => x.id !== group.id)
                          .map((x) => x.name)}
                        nodeTypeByName={nodeTypeByName}
                        onRemoveProxy={handleRemoveProxy}
                        onToggleEnabled={(gid) =>
                          setGroups((prev) =>
                            prev.map((x) =>
                              x.id === gid ? { ...x, enabled: !x.enabled } : x,
                            ),
                          )
                        }
                        onClearGroup={(gid) =>
                          setGroups((prev) =>
                            prev.map((x) =>
                              x.id === gid ? { ...x, proxies: [] } : x,
                            ),
                          )
                        }
                        onEditGroup={openEditGroupModal}
                        onDeleteGroup={(gid) =>
                          setGroups((prev) => prev.filter((x) => x.id !== gid))
                        }
                      />
                    ))}
                  </div>
                </SortableContext>
              )}
            </section>
          </div>

          <DragOverlay dropAnimation={null}>
            {activeDrag ? (
              <div className="px-3 py-1.5 rounded-lg bg-white border border-[#0F766E] shadow-lg text-[12.5px] font-medium text-[#132628] inline-flex items-center gap-1.5 pointer-events-none">
                <Check className="w-3.5 h-3.5 text-[#0F766E]" />
                <span className="truncate max-w-[240px]">{activeDrag.label}</span>
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      </div>

      {/* Add / Edit Group Modal */}
      {editingGroup && (
        <ModalShell
          title={isNewGroup ? '添加策略组' : '编辑策略组'}
          onClose={() => setEditingGroup(null)}
          maxWidthClass="max-w-md"
          footer={
            <>
              <button
                type="button"
                onClick={() => setEditingGroup(null)}
                className="h-8 px-3.5 cb-btn-secondary text-[13px] font-medium"
              >
                取消
              </button>
              <button
                type="submit"
                form="board-group-form"
                className="h-8 px-4 cb-btn-primary text-[13px] font-medium"
              >
                确定
              </button>
            </>
          }
        >
          <form id="board-group-form" onSubmit={saveEditingGroup} className="space-y-3.5">
            <div>
              <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                名称
              </label>
              <input
                type="text"
                autoFocus
                value={editingGroup.name}
                onChange={(e) =>
                  setEditingGroup({ ...editingGroup, name: e.target.value })
                }
                placeholder="例如：🇭🇰 香港节点"
                className="cb-input w-full h-9 px-3 text-[13px]"
              />
              <div className="flex flex-wrap gap-1 mt-1.5">
                {QUICK_EMOJIS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() =>
                      setEditingGroup({
                        ...editingGroup,
                        name: `${em} ${editingGroup.name.replace(/^[\p{Emoji}\uFE0F\u200D]+\s*/u, '')}`.trim(),
                      })
                    }
                    className="h-6 px-2 rounded bg-[#F7FAFA] border border-[#DCE7E5] hover:border-[#0F766E] text-[12.5px]"
                  >
                    {em}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                  类型
                </label>
                <select
                  value={editingGroup.type}
                  onChange={(e) =>
                    setEditingGroup({ ...editingGroup, type: e.target.value })
                  }
                  className="cb-input w-full h-9 px-2.5 text-[13px]"
                >
                  {GROUP_TYPES.map((t) => (
                    <option key={t.key} value={t.key}>
                      {t.label} ({t.key})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                  前置中转
                </label>
                <select
                  value={editingGroup.dialerProxyGroup ?? ''}
                  onChange={(e) =>
                    setEditingGroup({
                      ...editingGroup,
                      dialerProxyGroup: e.target.value || null,
                    })
                  }
                  className="cb-input w-full h-9 px-2.5 text-[13px]"
                >
                  <option value="">无</option>
                  {groups
                    .filter((g) => g.id !== editingGroup.id)
                    .map((g) => (
                      <option key={g.id} value={g.name}>
                        组: {g.name}
                      </option>
                    ))}
                  {eligibleNodes.map((n) => (
                    <option key={n.id} value={n.name}>
                      节点: {n.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {PROBE_TYPES.has(editingGroup.type) && (
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                    测速 URL
                  </label>
                  <input
                    type="text"
                    value={editingGroup.url ?? 'https://www.gstatic.com/generate_204'}
                    onChange={(e) =>
                      setEditingGroup({ ...editingGroup, url: e.target.value })
                    }
                    className="cb-input w-full h-9 px-3 font-mono text-[12px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                    间隔 (秒)
                  </label>
                  <input
                    type="number"
                    min={30}
                    value={editingGroup.interval ?? 300}
                    onChange={(e) =>
                      setEditingGroup({
                        ...editingGroup,
                        interval: Number(e.target.value) || 300,
                      })
                    }
                    className="cb-input w-full h-9 px-3 font-mono text-[12.5px]"
                  />
                </div>
              </div>
            )}
          </form>
        </ModalShell>
      )}
    </div>
  );
};
