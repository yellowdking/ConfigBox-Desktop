import React, { useMemo, useState } from 'react';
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
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  shortId,
  type ProxyGroupEntry,
  type ProxyNode,
} from '../../types';

export const BUILTIN_POLICIES = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
]);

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

export function dedupeProxies(list: string[], selfName?: string): string[] {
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
      className={`group relative rounded-lg border px-2 py-1.5 transition-colors bg-[#F3F6F6] ${
        isDragging
          ? 'opacity-45 border-[#0F766E]'
          : 'border-[#C4D2D0] hover:border-[#A6B9B6]'
      }`}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <span
          {...attributes}
          {...listeners}
          className="cursor-grab active:cursor-grabbing text-[#6F8588] hover:text-[#1B2C2E] shrink-0"
          title="拖拽到右侧策略组"
        >
          <GripVertical className="w-3.5 h-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-medium text-[#1B2C2E] truncate">
            {node.name}
          </div>
          <div className="flex items-center gap-1 mt-0.5">
            <span className="px-1.5 py-[1px] rounded bg-[#DCE5E4] text-[10px] font-mono font-medium text-[#4C6366] uppercase">
              {node.type}
            </span>
            {node.tags[0] && (
              <span className="px-1.5 py-[1px] rounded bg-[#D4E8E5] text-[10px] font-medium text-[#0B5A54] truncate max-w-[100px]">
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
            className="h-6 w-6 rounded-md inline-flex items-center justify-center text-[#6F8588] hover:text-[#0F766E] hover:bg-[#D4E8E5] shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {menuOpen && groups.length > 0 && (
        <div
          className="mt-1.5 pt-1.5 border-t border-[#C4D2D0] flex flex-wrap gap-1"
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
                    ? 'bg-[#D4E8E5] border-[#9AC4BD] text-[#0B5A54]'
                    : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366] hover:border-[#0F766E] hover:text-[#0F766E]'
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
      <span className="truncate max-w-[125px]">{name}</span>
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
      className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-[#E8EEED] border border-[#C4D2D0] hover:border-[#A6B9B6] group"
    >
      <span
        {...attributes}
        {...listeners}
        className="cursor-grab active:cursor-grabbing text-[#6F8588] hover:text-[#1B2C2E] shrink-0"
      >
        <GripVertical className="w-3.5 h-3.5" />
      </span>
      <span className={`px-1.5 py-[1px] rounded text-[10px] font-mono shrink-0 ${kindClass}`}>
        {kindLabel}
      </span>
      <span className="text-[12.5px] font-medium text-[#1B2C2E] truncate flex-1">
        {proxyName}
      </span>
      <button
        type="button"
        onClick={onRemove}
        title="移出策略组"
        className="h-5 w-5 rounded inline-flex items-center justify-center text-[#6F8588] hover:text-[#AA303B] hover:bg-[#F4DFE0] opacity-70 group-hover:opacity-100 shrink-0 transition-colors"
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
  onDeleteGroup: (group: ProxyGroupEntry) => void;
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
      <div className="px-3 py-2.5 bg-[#E8EEED] border-b border-[#C4D2D0] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            {...attributes}
            {...listeners}
            className="cursor-grab active:cursor-grabbing text-[#6F8588] hover:text-[#1B2C2E] shrink-0"
            title="拖拽调整策略组顺序"
          >
            <GripVertical className="w-4 h-4" />
          </span>
          <button
            type="button"
            onClick={() => onEditGroup(group)}
            className="text-[13.5px] font-semibold text-[#1B2C2E] hover:text-[#0F766E] truncate text-left"
          >
            {group.name}
          </button>
          <span className="px-1.5 py-0.5 rounded bg-[#DCE5E4] text-[10.5px] font-mono text-[#4C6366] shrink-0">
            {group.type}
          </span>
          <span className="text-[11px] font-mono text-[#6F8588] tabular-nums shrink-0">
            {group.proxies.length}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onToggleEnabled(group.id)}
            className={`px-1.5 py-0.5 rounded text-[11px] font-medium border transition-colors ${
              group.enabled
                ? 'cb-badge-emerald'
                : 'bg-[#F3F6F6] border-[#C4D2D0] text-[#6F8588]'
            }`}
          >
            {group.enabled ? '启用' : '停用'}
          </button>
          <button
            type="button"
            onClick={() => onEditGroup(group)}
            title="编辑策略组"
            className="h-6 w-6 rounded inline-flex items-center justify-center text-[#4C6366] hover:text-[#0F766E] hover:bg-[#DCE5E4]"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          {group.proxies.length > 0 && (
            <button
              type="button"
              onClick={() => onClearGroup(group.id)}
              className="h-6 px-1.5 rounded text-[11px] text-[#4C6366] hover:text-[#8F4C07] hover:bg-[#F2E7D3]"
            >
              清空
            </button>
          )}
          <button
            type="button"
            onClick={() => onDeleteGroup(group)}
            title="移除策略组"
            className="h-6 w-6 rounded inline-flex items-center justify-center text-[#6F8588] hover:text-[#AA303B] hover:bg-[#F4DFE0]"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {group.dialerProxyGroup && (
        <div className="px-3 py-1 bg-[#D4E8E5]/55 border-b border-[#C4D2D0] text-[11.5px] text-[#0B5A54] flex items-center gap-1.5">
          <span className="font-medium">前置:</span>
          <span className="font-mono truncate">{group.dialerProxyGroup}</span>
        </div>
      )}

      <div
        ref={setDropRef}
        className="p-2 max-h-[360px] min-h-[96px] overflow-y-auto space-y-1 bg-[#F3F6F6]"
      >
        <SortableContext items={itemIds} strategy={verticalListSortingStrategy}>
          {group.proxies.length === 0 ? (
            <div className="h-[78px] rounded-lg border border-dashed border-[#A6B9B6] bg-[#E8EEED] flex items-center justify-center text-[12px] text-[#6F8588]">
              拖拽节点到此
            </div>
          ) : (
            group.proxies.map((proxyName) => {
              let kindLabel = 'node';
              let kindClass = 'bg-[#DCE5E4] text-[#4C6366]';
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

export interface StepAssignBoardProps {
  selectedGroups: ProxyGroupEntry[];
  selectedNodes: ProxyNode[];
  onChangeGroups: (next: ProxyGroupEntry[]) => void;
  onRemoveGroup: (group: ProxyGroupEntry) => void;
  onEditGroup: (group: ProxyGroupEntry) => void;
  onAddGroup: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export const StepAssignBoard: React.FC<StepAssignBoardProps> = ({
  selectedGroups,
  selectedNodes,
  onChangeGroups,
  onRemoveGroup,
  onEditGroup,
  onAddGroup,
  onNotify,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [protoFilter, setProtoFilter] = useState('全部');
  const [tagFilter, setTagFilter] = useState('全部');
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const { setNodeRef: setPoolDropRef, isOver: isOverPool } = useDroppable({
    id: 'available-pool',
    data: { kind: 'available-pool' },
  });

  const { setNodeRef: setAllGroupsDropRef, isOver: isOverAllGroups } =
    useDroppable({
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
    for (const n of selectedNodes) map.set(n.name, n.type);
    return map;
  }, [selectedNodes]);

  const usageCountByName = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of selectedGroups) {
      for (const p of g.proxies) {
        map.set(p, (map.get(p) ?? 0) + 1);
      }
    }
    return map;
  }, [selectedGroups]);

  const protocols = useMemo(() => {
    const set = new Set<string>();
    for (const n of selectedNodes) set.add(n.type.toUpperCase());
    return ['全部', ...Array.from(set).sort()];
  }, [selectedNodes]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const n of selectedNodes) {
      for (const t of n.tags) if (t.trim()) set.add(t.trim());
    }
    return ['全部', ...Array.from(set).sort()];
  }, [selectedNodes]);

  const filteredNodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return selectedNodes.filter((n) => {
      if (protoFilter !== '全部' && n.type.toUpperCase() !== protoFilter) {
        return false;
      }
      if (tagFilter !== '全部' && !n.tags.includes(tagFilter)) return false;
      if (onlyUnassigned && (usageCountByName.get(n.name) ?? 0) > 0) {
        return false;
      }
      if (q) {
        const hay = `${n.name} ${n.server} ${n.type} ${n.tags.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    selectedNodes,
    protoFilter,
    tagFilter,
    onlyUnassigned,
    searchQuery,
    usageCountByName,
  ]);

  const addNamesToGroup = (groupId: string, names: string[]) => {
    if (names.length === 0) return;
    onChangeGroups(
      selectedGroups.map((g) =>
        g.id === groupId
          ? { ...g, proxies: dedupeProxies([...g.proxies, ...names], g.name) }
          : g,
      ),
    );
  };

  const addNamesToAllEnabledGroups = (names: string[]) => {
    if (names.length === 0) return;
    onChangeGroups(
      selectedGroups.map((g) =>
        g.enabled
          ? { ...g, proxies: dedupeProxies([...g.proxies, ...names], g.name) }
          : g,
      ),
    );
  };

  const handleRemoveProxy = (groupId: string, proxyName: string) => {
    onChangeGroups(
      selectedGroups.map((g) =>
        g.id === groupId
          ? { ...g, proxies: g.proxies.filter((p) => p !== proxyName) }
          : g,
      ),
    );
  };

  const handleFillFirstGroup = () => {
    if (selectedGroups.length === 0 || selectedNodes.length === 0) return;
    const first = selectedGroups[0];
    addNamesToGroup(
      first.id,
      selectedNodes.map((n) => n.name),
    );
    onNotify(`已填充 ${selectedNodes.length} 个节点到 ${first.name}`);
  };

  const handleAutoRegion = () => {
    const regionGroups: ProxyGroupEntry[] = [];
    for (const preset of REGION_PRESETS) {
      const matched = selectedNodes
        .filter((n) => {
          const lower = n.name.toLowerCase();
          return preset.keywords.some((kw) => lower.includes(kw));
        })
        .map((n) => n.name);
      if (matched.length > 0) {
        regionGroups.push({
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
    if (regionGroups.length === 0) {
      onNotify('未识别到常见地区节点', true);
      return;
    }
    const next = selectedGroups.map((g) => ({ ...g, proxies: [...g.proxies] }));
    const regionNames = regionGroups.map((rg) => rg.name);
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
    onChangeGroups(next);
    onNotify(`已生成 ${regionGroups.length} 个地区分组`);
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
      const g = selectedGroups.find((x) => x.id === data?.groupId);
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

    if (activeKind === 'col') {
      const srcId = String(activeData?.groupId ?? '');
      const dstId = resolveTargetGroupId();
      if (!dstId || srcId === dstId) return;
      const oldIdx = selectedGroups.findIndex((g) => g.id === srcId);
      const newIdx = selectedGroups.findIndex((g) => g.id === dstId);
      if (oldIdx >= 0 && newIdx >= 0) {
        onChangeGroups(arrayMove(selectedGroups, oldIdx, newIdx));
      }
      return;
    }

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
      if (targetGroupId) addNamesToGroup(targetGroupId, [name]);
      return;
    }

    if (activeKind === 'batch-filtered') {
      const names = filteredNodes.map((n) => n.name);
      if (names.length === 0) return;
      if (overKind === 'drop-all-groups') {
        addNamesToAllEnabledGroups(names);
        return;
      }
      const targetGroupId = resolveTargetGroupId();
      if (targetGroupId) addNamesToGroup(targetGroupId, names);
      return;
    }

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
        onChangeGroups(
          selectedGroups.map((g) => {
            if (g.id !== srcGroupId) return g;
            const oldIdx = g.proxies.indexOf(proxyName);
            const newIdx = g.proxies.indexOf(dstProxy);
            if (oldIdx < 0 || newIdx < 0) return g;
            return { ...g, proxies: arrayMove(g.proxies, oldIdx, newIdx) };
          }),
        );
      } else {
        onChangeGroups(
          selectedGroups.map((g) => {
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
    () => selectedGroups.map((g) => `col::${g.id}`),
    [selectedGroups],
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={kanbanCollision}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
    >
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Fixed Column: ONLY Selected Nodes */}
        <aside
          ref={setPoolDropRef}
          className={`w-[290px] shrink-0 bg-[#F3F6F6] border-r flex flex-col overflow-hidden transition-colors ${
            isOverPool
              ? 'border-[#0F766E] bg-[#D4E8E5]/35'
              : 'border-[#C4D2D0]'
          }`}
        >
          <div className="p-3 border-b border-[#C4D2D0] space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-[#1B2C2E]">
                已选节点 ({filteredNodes.length}/{selectedNodes.length})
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
              <Search className="w-3.5 h-3.5 text-[#6F8588] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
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
                onClick={() => setOnlyUnassigned((v) => !v)}
                className={`h-7 px-2 rounded-md border text-[11.5px] font-medium shrink-0 transition-colors ${
                  onlyUnassigned
                    ? 'cb-badge-jade'
                    : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366] hover:text-[#1B2C2E]'
                }`}
              >
                未分配
              </button>
            </div>

            <div className="pt-1 flex flex-wrap gap-1">
              <DraggableRefChip name="DIRECT" isGroup={false} />
              <DraggableRefChip name="REJECT" isGroup={false} />
              {selectedGroups.map((g) => (
                <DraggableRefChip key={g.id} name={g.name} isGroup={true} />
              ))}
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1.5 bg-[#E8EEED]">
            {filteredNodes.length === 0 ? (
              <div className="py-10 text-center text-[12.5px] text-[#6F8588]">
                {selectedNodes.length === 0
                  ? '请先在「2. 选节点」选择节点'
                  : '暂无匹配节点'}
              </div>
            ) : (
              filteredNodes.map((node) => (
                <DraggablePoolNode
                  key={node.id}
                  node={node}
                  usageCount={usageCountByName.get(node.name) ?? 0}
                  groups={selectedGroups}
                  onQuickAdd={(gid, pname) => addNamesToGroup(gid, [pname])}
                />
              ))
            )}
          </div>
        </aside>

        {/* Right Kanban Area: ONLY Selected Groups */}
        <section className="flex-1 min-w-0 overflow-y-auto p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-[#4C6366]">
              已选 {selectedGroups.length} 个策略组
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {selectedGroups.length > 0 && selectedNodes.length > 0 && (
                <button
                  type="button"
                  onClick={handleFillFirstGroup}
                  className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[#0F766E]" />
                  <span>一键填充到首组</span>
                </button>
              )}
              {selectedNodes.length > 0 && (
                <button
                  type="button"
                  onClick={handleAutoRegion}
                  className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1"
                >
                  <Globe className="w-3.5 h-3.5 text-[#0F766E]" />
                  <span>按地区补充分组</span>
                </button>
              )}
              <button
                type="button"
                onClick={onAddGroup}
                className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5 text-[#0F766E]" />
                <span>新建策略组</span>
              </button>
            </div>
          </div>

          {isDraggingPoolOrBatch && (
            <div
              ref={setAllGroupsDropRef}
              className={`h-11 rounded-xl border-2 border-dashed flex items-center justify-center text-[13px] font-medium transition-colors ${
                isOverAllGroups
                  ? 'bg-[#D4E8E5] border-[#0F766E] text-[#0B5A54]'
                  : 'bg-[#F3F6F6]/90 border-[#9AC4BD] text-[#4C6366]'
              }`}
            >
              拖到此处：加入全部启用策略组
            </div>
          )}

          {selectedGroups.length === 0 ? (
            <div className="cb-card p-10 text-center space-y-3">
              <div className="text-[13px] text-[#4C6366]">
                请先在「1. 选策略组」挑选策略组
              </div>
              <button
                type="button"
                onClick={onAddGroup}
                className="h-8 px-4 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新建策略组</span>
              </button>
            </div>
          ) : (
            <SortableContext
              items={groupColumnIds}
              strategy={rectSortingStrategy}
            >
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5 items-start">
                {selectedGroups.map((group) => (
                  <SortableGroupColumn
                    key={group.id}
                    group={group}
                    otherGroupNames={selectedGroups
                      .filter((x) => x.id !== group.id)
                      .map((x) => x.name)}
                    nodeTypeByName={nodeTypeByName}
                    onRemoveProxy={handleRemoveProxy}
                    onToggleEnabled={(gid) =>
                      onChangeGroups(
                        selectedGroups.map((x) =>
                          x.id === gid ? { ...x, enabled: !x.enabled } : x,
                        ),
                      )
                    }
                    onClearGroup={(gid) =>
                      onChangeGroups(
                        selectedGroups.map((x) =>
                          x.id === gid ? { ...x, proxies: [] } : x,
                        ),
                      )
                    }
                    onEditGroup={onEditGroup}
                    onDeleteGroup={onRemoveGroup}
                  />
                ))}
              </div>
            </SortableContext>
          )}
        </section>
      </div>

      <DragOverlay dropAnimation={null}>
        {activeDrag ? (
          <div className="px-3 py-1.5 rounded-lg bg-[#F3F6F6] border border-[#0F766E] shadow-lg text-[12.5px] font-medium text-[#1B2C2E] inline-flex items-center gap-1.5 pointer-events-none">
            <Check className="w-3.5 h-3.5 text-[#0F766E]" />
            <span className="truncate max-w-[240px]">{activeDrag.label}</span>
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
};
