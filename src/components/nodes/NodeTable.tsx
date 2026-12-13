import React, { useState } from 'react';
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
  ArrowLeftRight,
  Check,
  Copy,
  Edit3,
  Globe,
  GripVertical,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatHostPort,
  isIpLiteral,
  type LatencyState,
  type ProxyNode,
} from '../../types';
import { EgressIpChip, LatencyChip, SpeedChip } from '../common/SpeedtestBar';

const ROW_GRID =
  'grid grid-cols-[20px_18px_66px_minmax(130px,1.35fr)_minmax(150px,1fr)_150px_112px] lg:grid-cols-[20px_18px_66px_minmax(150px,1.4fr)_104px_minmax(175px,1fr)_186px_112px] items-center gap-2.5';

function protocolBadgeClass(type: string): string {
  const t = type.toLowerCase();
  if (t === 'ss' || t === 'shadowsocks') return 'cb-badge-emerald';
  if (t === 'vless' || t === 'vmess') return 'cb-badge-jade';
  if (t === 'trojan' || t === 'hysteria2' || t === 'hysteria') return 'cb-badge-ice';
  if (t === 'tuic' || t === 'anytls' || t === 'mieru') return 'cb-badge-amber';
  return 'bg-[#DCE5E4] text-[#4C6366] border border-[#C4D2D0]';
}

interface SortableNodeRowProps {
  node: ProxyNode;
  canReorder: boolean;
  isSelected: boolean;
  latency?: LatencyState;
  isRenaming: boolean;
  renameDraft: string;
  onChangeRenameDraft: (val: string) => void;
  onStartRename: () => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onToggleSelect: (shiftKey: boolean) => void;
  onTestNode: (mode?: 'full') => void;
  onCopyIp: (ip: string) => void;
  onConvertToIp: () => void;
  onRestoreDomain: () => void;
  onBindRelay: () => void;
  onInspectEdit: () => void;
  onCopyUri: () => void;
  onDelete: () => void;
}

const SortableNodeRow: React.FC<SortableNodeRowProps> = ({
  node,
  canReorder,
  isSelected,
  latency,
  isRenaming,
  renameDraft,
  onChangeRenameDraft,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onToggleSelect,
  onTestNode,
  onCopyIp,
  onConvertToIp,
  onRestoreDomain,
  onBindRelay,
  onInspectEdit,
  onCopyUri,
  onDelete,
}) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: node.id,
    disabled: !canReorder,
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.55 : 1,
  };

  const isDomain = !isIpLiteral(node.server);
  const canRestore = Boolean(node.originalDomain?.trim()) && !isDomain;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group ${ROW_GRID} px-3 py-2 rounded-xl border transition-colors ${
        isSelected
          ? 'bg-[#D4E8E5]/65 border-[#0F766E]'
          : 'bg-[#F3F6F6] border-[#C4D2D0] hover:border-[#A6B9B6]'
      }`}
    >
      {/* Drag Handle */}
      <button
        type="button"
        {...attributes}
        {...listeners}
        disabled={!canReorder}
        title={canReorder ? '拖拽排序' : '仅在默认全部视图下可拖拽排序'}
        className={`w-5 h-6 flex items-center justify-center rounded text-[#6F8588] ${
          canReorder
            ? 'cursor-grab active:cursor-grabbing hover:text-[#1B2C2E]'
            : 'opacity-25 cursor-not-allowed'
        }`}
      >
        <GripVertical className="w-3.5 h-3.5" />
      </button>

      {/* Checkbox */}
      <button
        type="button"
        onClick={(e) => onToggleSelect(e.shiftKey)}
        aria-label="选择节点"
        className={`w-4 h-4 rounded flex items-center justify-center border transition-colors ${
          isSelected
            ? 'bg-[#0F766E] border-[#0F766E] text-white'
            : 'bg-[#F3F6F6] border-[#A6B9B6] hover:border-[#0F766E]'
        }`}
      >
        {isSelected && <Check className="w-3 h-3 stroke-[2.5]" />}
      </button>

      {/* Protocol Badge */}
      <span
        className={`w-[66px] text-center px-1.5 py-0.5 rounded-md font-mono text-[11px] font-semibold uppercase truncate ${protocolBadgeClass(
          node.type,
        )}`}
      >
        {node.type}
      </span>

      {/* Name + Inline Rename */}
      <div className="min-w-0 flex items-center gap-1">
        {isRenaming ? (
          <div className="flex items-center gap-1 w-full">
            <input
              type="text"
              autoFocus
              value={renameDraft}
              onChange={(e) => onChangeRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onCommitRename();
                if (e.key === 'Escape') onCancelRename();
              }}
              className="h-7 flex-1 min-w-0 px-2 cb-input text-[13px]"
            />
            <button
              type="button"
              onClick={onCommitRename}
              className="w-6 h-6 rounded-md cb-badge-jade inline-flex items-center justify-center shrink-0"
            >
              <Check className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onCancelRename}
              className="w-6 h-6 rounded-md bg-[#DCE5E4] text-[#4C6366] inline-flex items-center justify-center shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <>
            <button
              type="button"
              onClick={onInspectEdit}
              className="text-[13.5px] font-medium text-[#1B2C2E] hover:text-[#0F766E] truncate text-left min-w-0 flex-1"
              title={node.name}
            >
              {node.name}
            </button>
            <button
              type="button"
              onClick={onStartRename}
              title="重命名"
              className="opacity-0 group-hover:opacity-100 w-6 h-6 rounded-md inline-flex items-center justify-center text-[#6F8588] hover:text-[#1B2C2E] hover:bg-[#DCE5E4] shrink-0 transition-opacity"
            >
              <Pencil className="w-3 h-3" />
            </button>
          </>
        )}
      </div>

      {/* Tags */}
      <div className="hidden lg:flex items-center gap-1 min-w-0 overflow-hidden">
        {node.tags.slice(0, 1).map((tag) => (
          <span
            key={tag}
            title={node.tags.join(', ')}
            className="px-2 py-0.5 rounded-md bg-[#DCE5E4] border border-[#C4D2D0] text-[#4C6366] text-[11.5px] truncate max-w-[78px]"
          >
            {tag}
          </span>
        ))}
        {node.tags.length > 1 && (
          <span className="text-[11px] font-mono text-[#6F8588] shrink-0">
            +{node.tags.length - 1}
          </span>
        )}
      </div>

      {/* Server:Port + Fixed-Slot DNS/IP Toggle */}
      <div className="min-w-0 flex items-center gap-1.5">
        <span
          className="font-mono text-[12px] text-[#4C6366] truncate flex-1 min-w-0"
          title={formatHostPort(node.server, node.port)}
        >
          {formatHostPort(node.server, node.port)}
        </span>
        <div className="w-6 h-6 shrink-0 flex items-center justify-center">
          {isDomain ? (
            <button
              type="button"
              onClick={onConvertToIp}
              title="解析域名为 IP"
              className="w-6 h-6 rounded-md inline-flex items-center justify-center text-[#4C6366] hover:text-[#0F766E] hover:bg-[#D4E8E5] transition-colors"
            >
              <Globe className="w-3.5 h-3.5" />
            </button>
          ) : canRestore ? (
            <button
              type="button"
              onClick={onRestoreDomain}
              title={`恢复域名: ${node.originalDomain}`}
              className="w-6 h-6 rounded-md inline-flex items-center justify-center text-[#215878] bg-[#DCE9F2] hover:brightness-95 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Relay + Latency / Speed */}
      <div className="flex items-center justify-end gap-1.5 min-w-0 overflow-hidden">
        {node.dialerProxy && (
          <span
            title={`中转: ${node.dialerProxy}`}
            className="px-2 py-0.5 rounded-md cb-badge-amber text-[11px] font-medium max-w-[80px] truncate"
          >
            ⛓ {node.dialerProxy}
          </span>
        )}
        <LatencyChip latency={latency} onClick={() => onTestNode()} />
        <SpeedChip latency={latency} onClick={() => onTestNode('full')} />
        <EgressIpChip egressIp={latency?.egressIp} onCopy={onCopyIp} />
      </div>

      {/* Inline Row Actions */}
      <div className="flex items-center justify-end gap-0.5">
        <button
          type="button"
          onClick={onBindRelay}
          title="链式代理"
          className={`w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors ${
            node.dialerProxy
              ? 'text-[#8F4C07] bg-[#F2E7D3]'
              : 'text-[#4C6366] hover:text-[#1B2C2E] hover:bg-[#DCE5E4]'
          }`}
        >
          <ArrowLeftRight className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onInspectEdit}
          title="查看 / 编辑"
          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[#4C6366] hover:text-[#1B2C2E] hover:bg-[#DCE5E4] transition-colors"
        >
          <Edit3 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onCopyUri}
          title="复制 URI"
          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[#4C6366] hover:text-[#1B2C2E] hover:bg-[#DCE5E4] transition-colors"
        >
          <Copy className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onDelete}
          title="删除节点"
          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-[#6F8588] hover:text-[#AA303B] hover:bg-[#F4DFE0] transition-colors"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

export interface NodeTableProps {
  nodes: ProxyNode[];
  canReorder: boolean;
  selectedIds: Set<string>;
  latencies: Record<string, LatencyState>;
  onToggleSelect: (nodeId: string, shiftKey: boolean) => void;
  onReorderNodes: (orderedIds: string[]) => Promise<void>;
  onRenameNode: (nodeId: string, newName: string) => Promise<boolean>;
  onTestNodes: (nodes: ProxyNode[], mode?: 'full') => Promise<void>;
  onCopyIp: (ip: string) => void;
  onConvertToIp: (nodeIds: string[]) => Promise<void>;
  onRestoreDomain: (nodeIds: string[]) => Promise<void>;
  onBindRelay: (node: ProxyNode) => void;
  onEditNode: (node: ProxyNode) => void;
  onCopyUri: (node: ProxyNode) => Promise<void>;
  onDeleteNode: (nodeId: string) => Promise<void>;
}

export const NodeTable: React.FC<NodeTableProps> = ({
  nodes,
  canReorder,
  selectedIds,
  latencies,
  onToggleSelect,
  onReorderNodes,
  onRenameNode,
  onTestNodes,
  onCopyIp,
  onConvertToIp,
  onRestoreDomain,
  onBindRelay,
  onEditNode,
  onCopyUri,
  onDeleteNode,
}) => {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    }),
  );

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = nodes.findIndex((n) => n.id === active.id);
    const newIndex = nodes.findIndex((n) => n.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const reordered = arrayMove(nodes, oldIndex, newIndex).map((n) => n.id);
    void onReorderNodes(reordered);
  };

  const commitRename = async (node: ProxyNode) => {
    const next = renameDraft.trim();
    setRenamingId(null);
    if (next && next !== node.name) {
      await onRenameNode(node.id, next);
    }
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
    >
      <SortableContext
        items={nodes.map((n) => n.id)}
        strategy={verticalListSortingStrategy}
      >
        <div className="space-y-1.5">
          <div
            className={`${ROW_GRID} px-3 py-2 rounded-xl bg-[#E8EEED] border border-[#C4D2D0] text-[11.5px] font-semibold text-[#6F8588] select-none`}
          >
            <span />
            <span />
            <span className="text-center">协议</span>
            <span>节点</span>
            <span className="hidden lg:block">标签</span>
            <span>地址</span>
            <span className="text-right">测速</span>
            <span className="text-right">操作</span>
          </div>
          {nodes.map((node) => (
            <SortableNodeRow
              key={node.id}
              node={node}
              canReorder={canReorder}
              isSelected={selectedIds.has(node.id)}
              latency={latencies[node.id]}
              isRenaming={renamingId === node.id}
              renameDraft={renameDraft}
              onChangeRenameDraft={setRenameDraft}
              onStartRename={() => {
                setRenamingId(node.id);
                setRenameDraft(node.name);
              }}
              onCommitRename={() => void commitRename(node)}
              onCancelRename={() => setRenamingId(null)}
              onToggleSelect={(shift) => onToggleSelect(node.id, shift)}
              onTestNode={(mode) => void onTestNodes([node], mode)}
              onCopyIp={onCopyIp}
              onConvertToIp={() => void onConvertToIp([node.id])}
              onRestoreDomain={() => void onRestoreDomain([node.id])}
              onBindRelay={() => onBindRelay(node)}
              onInspectEdit={() => onEditNode(node)}
              onCopyUri={() => void onCopyUri(node)}
              onDelete={() => void onDeleteNode(node.id)}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
};
