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
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AlertTriangle,
  Edit3,
  GripVertical,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import {
  shortId,
  type ConfigTemplate,
  type RuleEntry,
  type WorkspaceSnapshot,
} from '../../types';
import { ModalShell } from '../common/ModalShell';

const PAGE_STEP = 150;

const BUILTIN_TARGETS = ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS'];

const RULE_TYPES = [
  'DOMAIN-SUFFIX',
  'DOMAIN',
  'DOMAIN-KEYWORD',
  'IP-CIDR',
  'IP-CIDR6',
  'GEOIP',
  'GEOSITE',
  'PROCESS-NAME',
  'RULE-SET',
  'MATCH',
];

function parseBatchRules(text: string, fallbackTarget: string): RuleEntry[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const clean = line.replace(/^-\s*/, '').trim();
      const parts = clean.split(',').map((s) => s.trim());
      if (parts.length >= 4) {
        const noResolve = parts.slice(3).some((p) => p.toLowerCase() === 'no-resolve');
        return {
          id: shortId(),
          type: parts[0],
          payload: parts[1],
          target: parts[2] || fallbackTarget,
          noResolve,
          enabled: true,
        };
      }
      if (parts.length === 3) {
        return {
          id: shortId(),
          type: parts[0],
          payload: parts[1],
          target: parts[2] || fallbackTarget,
          noResolve: false,
          enabled: true,
        };
      }
      if (parts.length === 2) {
        return {
          id: shortId(),
          type: parts[0],
          payload: '',
          target: parts[1] || fallbackTarget,
          noResolve: false,
          enabled: true,
        };
      }
      return {
        id: shortId(),
        type: 'DOMAIN-SUFFIX',
        payload: parts[0],
        target: fallbackTarget,
        noResolve: false,
        enabled: true,
      };
    });
}

interface SortableRuleRowProps {
  rule: RuleEntry;
  canDrag: boolean;
  selected: boolean;
  isOrphan: boolean;
  targetOptions: string[];
  onToggleSelect: (id: string, shiftKey: boolean) => void;
  onToggleEnabled: (id: string) => void;
  onChangeTarget: (id: string, nextTarget: string) => void;
  onEdit: (rule: RuleEntry) => void;
  onDelete: (rule: RuleEntry) => void;
}

const SortableRuleRow: React.FC<SortableRuleRowProps> = ({
  rule,
  canDrag,
  selected,
  isOrphan,
  targetOptions,
  onToggleSelect,
  onToggleEnabled,
  onChangeTarget,
  onEdit,
  onDelete,
}) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: rule.id, disabled: !canDrag });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.55 : rule.enabled ? 1 : 0.55,
  };

  const hasCurrentTarget = targetOptions.includes(rule.target);

  return (
    <tr
      ref={setNodeRef}
      style={style}
      className={`border-b border-[#C4D2D0]/80 transition-colors ${
        selected ? 'bg-[#D4E8E5]/55' : 'hover:bg-[#E8EEED]'
      }`}
    >
      <td className="py-2 pl-3.5 pr-1.5 w-9">
        <input
          type="checkbox"
          checked={selected}
          onChange={(e) => {
            const nativeEv = e.nativeEvent as MouseEvent;
            onToggleSelect(rule.id, Boolean(nativeEv.shiftKey));
          }}
          className="w-3.5 h-3.5 accent-[#0F766E] cursor-pointer"
        />
      </td>

      <td className="py-2 px-1 w-7">
        <span
          {...(canDrag ? attributes : {})}
          {...(canDrag ? listeners : {})}
          className={`inline-flex items-center justify-center ${
            canDrag
              ? 'cursor-grab active:cursor-grabbing text-[#6F8588] hover:text-[#1B2C2E]'
              : 'text-[#C4D2D0] cursor-not-allowed'
          }`}
          title={canDrag ? '拖拽排序' : '筛选状态下不可排序'}
        >
          <GripVertical className="w-3.5 h-3.5" />
        </span>
      </td>

      <td className="py-2 px-2 w-14">
        <button
          type="button"
          onClick={() => onToggleEnabled(rule.id)}
          className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors ${
            rule.enabled
              ? 'cb-badge-emerald'
              : 'bg-[#E8EEED] border-[#C4D2D0] text-[#6F8588]'
          }`}
        >
          {rule.enabled ? '启用' : '停用'}
        </button>
      </td>

      <td className="py-2 px-2 w-36">
        <span className="px-2 py-0.5 rounded bg-[#DCE5E4] text-[11px] font-mono font-medium text-[#4C6366] inline-block">
          {rule.type}
        </span>
      </td>

      <td className="py-2 px-2 min-w-[200px] max-w-[420px]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-mono text-[12.5px] text-[#1B2C2E] truncate">
            {rule.type.toUpperCase() === 'MATCH'
              ? '(兜底 MATCH)'
              : rule.payload || '—'}
          </span>
          {rule.noResolve && (
            <span className="px-1.5 py-[1px] rounded cb-badge-ice text-[10px] font-mono shrink-0">
              no-resolve
            </span>
          )}
        </div>
      </td>

      <td className="py-2 px-2 w-48">
        <select
          value={rule.target}
          onChange={(e) => onChangeTarget(rule.id, e.target.value)}
          className={`cb-input h-7 px-2 text-[12px] w-full ${
            isOrphan ? 'border-[#E3B9BC] bg-[#F4DFE0] text-[#AA303B]' : ''
          }`}
        >
          {!hasCurrentTarget && (
            <option value={rule.target}>{rule.target} (未定义)</option>
          )}
          {targetOptions.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </td>

      <td className="py-2 pr-3.5 pl-2 w-20 text-right">
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => onEdit(rule)}
            title="编辑"
            className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#4C6366] hover:text-[#0F766E] hover:bg-[#D4E8E5]"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onDelete(rule)}
            title="删除"
            className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-[#6F8588] hover:text-[#AA303B] hover:bg-[#F4DFE0]"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </td>
    </tr>
  );
};

interface RuleFormModalProps {
  initial?: RuleEntry | null;
  targetOptions: string[];
  onSaveRules: (rules: RuleEntry[], isEdit: boolean) => Promise<void>;
  onClose: () => void;
}

const RuleFormModal: React.FC<RuleFormModalProps> = ({
  initial,
  targetOptions,
  onSaveRules,
  onClose,
}) => {
  const isEdit = Boolean(initial);
  const [addMode, setAddMode] = useState<'single' | 'batch'>('single');
  const [type, setType] = useState(initial?.type || 'DOMAIN-SUFFIX');
  const [payload, setPayload] = useState(initial?.payload || '');
  const [target, setTarget] = useState(
    initial?.target || targetOptions[0] || 'DIRECT',
  );
  const [customTarget, setCustomTarget] = useState('');
  const [useCustomTarget, setUseCustomTarget] = useState(false);
  const [noResolve, setNoResolve] = useState(initial?.noResolve ?? false);
  const [batchText, setBatchText] = useState('');
  const [saving, setSaving] = useState(false);

  const isMatch = type.toUpperCase() === 'MATCH';
  const effectiveTarget = useCustomTarget ? customTarget.trim() : target;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      if (!isEdit && addMode === 'batch') {
        const parsed = parseBatchRules(batchText, effectiveTarget || 'DIRECT');
        if (parsed.length === 0) return;
        await onSaveRules(parsed, false);
        onClose();
        return;
      }
      if (!effectiveTarget) return;
      if (!isMatch && !payload.trim()) return;
      const entry: RuleEntry = {
        id: initial?.id ?? shortId(),
        type,
        payload: isMatch ? '' : payload.trim(),
        target: effectiveTarget,
        noResolve,
        enabled: initial?.enabled ?? true,
      };
      await onSaveRules([entry], isEdit);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={isEdit ? '编辑规则' : '添加规则'}
      onClose={onClose}
      disabled={saving}
      maxWidthClass="max-w-lg"
      footer={
        <>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="h-8 px-3.5 cb-btn-secondary text-[13px] font-medium"
          >
            取消
          </button>
          <button
            type="submit"
            form="rule-form"
            disabled={saving}
            className="h-8 px-4 cb-btn-primary text-[13px] font-medium"
          >
            {saving ? '保存中...' : '确定'}
          </button>
        </>
      }
    >
      <form id="rule-form" onSubmit={handleSubmit} className="space-y-3.5">
        {!isEdit && (
          <div className="inline-flex p-1 rounded-lg bg-[#DCE5E4] border border-[#C4D2D0]">
            <button
              type="button"
              onClick={() => setAddMode('single')}
              className={`px-3 py-1 rounded-md text-[12.5px] font-medium transition-colors ${
                addMode === 'single'
                  ? 'bg-[#F3F6F6] text-[#0B5A54] shadow-sm'
                  : 'text-[#4C6366] hover:text-[#1B2C2E]'
              }`}
            >
              单条规则
            </button>
            <button
              type="button"
              onClick={() => setAddMode('batch')}
              className={`px-3 py-1 rounded-md text-[12.5px] font-medium transition-colors ${
                addMode === 'batch'
                  ? 'bg-[#F3F6F6] text-[#0B5A54] shadow-sm'
                  : 'text-[#4C6366] hover:text-[#1B2C2E]'
              }`}
            >
              批量粘贴
            </button>
          </div>
        )}

        {!isEdit && addMode === 'batch' ? (
          <div className="space-y-2">
            <textarea
              rows={7}
              autoFocus
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              placeholder={'DOMAIN-SUFFIX,openai.com,🚀 节点选择\nGEOIP,CN,DIRECT'}
              className="cb-input w-full p-3 font-mono text-[12px] leading-relaxed"
            />
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
                  类型
                </label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                  className="cb-input w-full h-9 px-2.5 text-[13px]"
                >
                  {RULE_TYPES.map((rt) => (
                    <option key={rt} value={rt}>
                      {rt}
                    </option>
                  ))}
                  {!RULE_TYPES.includes(type) && <option value={type}>{type}</option>}
                </select>
              </div>

              <div>
                <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
                  目标策略组
                </label>
                {useCustomTarget ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={customTarget}
                      onChange={(e) => setCustomTarget(e.target.value)}
                      placeholder="目标名称"
                      className="cb-input flex-1 h-9 px-2.5 text-[13px]"
                    />
                    <button
                      type="button"
                      onClick={() => setUseCustomTarget(false)}
                      className="h-9 px-2 cb-btn-secondary text-[12px]"
                    >
                      列表
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <select
                      value={targetOptions.includes(target) ? target : '__custom__'}
                      onChange={(e) => {
                        if (e.target.value === '__custom__') {
                          setCustomTarget(target);
                          setUseCustomTarget(true);
                        } else {
                          setTarget(e.target.value);
                        }
                      }}
                      className="cb-input flex-1 h-9 px-2.5 text-[13px]"
                    >
                      {targetOptions.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                      <option value="__custom__">自定义...</option>
                    </select>
                  </div>
                )}
              </div>
            </div>

            {!isMatch && (
              <div>
                <label className="block text-[12px] font-medium text-[#4C6366] mb-1">
                  匹配内容
                </label>
                <input
                  type="text"
                  autoFocus
                  value={payload}
                  onChange={(e) => setPayload(e.target.value)}
                  placeholder="例如：openai.com 或 192.168.0.0/16"
                  className="cb-input w-full h-9 px-3 font-mono text-[12.5px]"
                />
              </div>
            )}

            <label className="inline-flex items-center gap-2 text-[12.5px] text-[#1B2C2E] cursor-pointer">
              <input
                type="checkbox"
                checked={noResolve}
                onChange={(e) => setNoResolve(e.target.checked)}
                className="w-4 h-4 accent-[#0F766E]"
              />
              <span>no-resolve</span>
            </label>
          </div>
        )}
      </form>
    </ModalShell>
  );
};

export interface RulesViewProps {
  snapshot: WorkspaceSnapshot;
  selectedTemplateId: string;
  onSelectTemplateId: (templateId: string) => void;
  onSaveTemplate: (template: ConfigTemplate) => Promise<boolean>;
  onSaveTemplateWithUndo: (
    prev: ConfigTemplate,
    next: ConfigTemplate,
    undoMsg: string,
  ) => Promise<boolean>;
  onNotify: (msg: string, isError?: boolean) => void;
}

export const RulesView: React.FC<RulesViewProps> = ({
  snapshot,
  selectedTemplateId,
  onSelectTemplateId,
  onSaveTemplate,
  onSaveTemplateWithUndo,
  onNotify,
}) => {
  const template = useMemo(
    () =>
      snapshot.templates.find((t) => t.id === selectedTemplateId) ??
      snapshot.templates[0],
    [snapshot.templates, selectedTemplateId],
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('全部');
  const [targetFilter, setTargetFilter] = useState('全部');
  const [onlyOrphan, setOnlyOrphan] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastClickedIdRef = useRef<string | null>(null);
  const [batchTarget, setBatchTarget] = useState('DIRECT');

  const [editingRule, setEditingRule] = useState<RuleEntry | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  useEffect(() => {
    setSelectedIds(new Set());
    setVisibleLimit(PAGE_STEP);
  }, [template?.id]);

  const targetOptions = useMemo(() => {
    if (!template) return [...BUILTIN_TARGETS];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const g of template.proxyGroups) {
      if (!seen.has(g.name)) {
        seen.add(g.name);
        out.push(g.name);
      }
    }
    for (const b of BUILTIN_TARGETS) {
      if (!seen.has(b)) {
        seen.add(b);
        out.push(b);
      }
    }
    return out;
  }, [template]);

  const validTargetSet = useMemo(() => new Set(targetOptions), [targetOptions]);

  useEffect(() => {
    if (targetOptions.length > 0 && !targetOptions.includes(batchTarget)) {
      setBatchTarget(targetOptions[0]);
    }
  }, [targetOptions, batchTarget]);

  const rules = template?.rules ?? [];

  const orphanCount = useMemo(
    () =>
      rules.filter((r) => r.enabled && !validTargetSet.has(r.target)).length,
    [rules, validTargetSet],
  );

  const presentTypes = useMemo(() => {
    const set = new Set<string>();
    for (const r of rules) if (r.type.trim()) set.add(r.type.trim());
    return ['全部', ...Array.from(set).sort()];
  }, [rules]);

  const targetCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of rules) {
      const t = r.target.trim() || '未知';
      map.set(t, (map.get(t) ?? 0) + 1);
    }
    return Array.from(map.entries());
  }, [rules]);

  const filteredRules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rules.filter((r) => {
      if (typeFilter !== '全部' && r.type !== typeFilter) return false;
      if (targetFilter !== '全部' && r.target !== targetFilter) return false;
      if (onlyOrphan && (!r.enabled || validTargetSet.has(r.target))) {
        return false;
      }
      if (q) {
        const hay = `${r.type} ${r.payload} ${r.target}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rules, typeFilter, targetFilter, onlyOrphan, validTargetSet, searchQuery]);

  const canDrag =
    searchQuery.trim() === '' &&
    typeFilter === '全部' &&
    targetFilter === '全部' &&
    !onlyOrphan;

  const visibleRules = useMemo(
    () => filteredRules.slice(0, visibleLimit),
    [filteredRules, visibleLimit],
  );

  if (!template) {
    return (
      <div className="cb-card p-10 text-center text-[13px] text-[#4C6366]">
        暂无模板，请先在「模板」中创建
      </div>
    );
  }

  const updateRules = async (nextRules: RuleEntry[]) => {
    return onSaveTemplate({ ...template, rules: nextRules });
  };

  const handleToggleSelect = (id: string, shiftKey: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedIdRef.current) {
        const idxA = visibleRules.findIndex((r) => r.id === lastClickedIdRef.current);
        const idxB = visibleRules.findIndex((r) => r.id === id);
        if (idxA >= 0 && idxB >= 0) {
          const [start, end] = idxA <= idxB ? [idxA, idxB] : [idxB, idxA];
          for (let i = start; i <= end; i++) {
            next.add(visibleRules[i].id);
          }
          return next;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      lastClickedIdRef.current = id;
      return next;
    });
  };

  const allVisibleSelected =
    visibleRules.length > 0 && visibleRules.every((r) => selectedIds.has(r.id));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleRules.map((r) => r.id)));
    }
  };

  const handleDragEnd = (event: DragEndEvent) => {
    if (!canDrag) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = rules.findIndex((r) => r.id === active.id);
    const newIdx = rules.findIndex((r) => r.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    void updateRules(arrayMove(rules, oldIdx, newIdx));
  };

  const handleDeleteOne = (rule: RuleEntry) => {
    const nextRules = rules.filter((r) => r.id !== rule.id);
    void onSaveTemplateWithUndo(
      template,
      { ...template, rules: nextRules },
      '已删除规则',
    );
  };

  const handleBatchToggle = async (enabled: boolean) => {
    if (selectedIds.size === 0) return;
    const nextRules = rules.map((r) =>
      selectedIds.has(r.id) ? { ...r, enabled } : r,
    );
    await updateRules(nextRules);
  };

  const handleBatchTarget = async () => {
    if (selectedIds.size === 0) return;
    const nextRules = rules.map((r) =>
      selectedIds.has(r.id) ? { ...r, target: batchTarget } : r,
    );
    const ok = await updateRules(nextRules);
    if (ok) onNotify(`已将 ${selectedIds.size} 条规则指向 ${batchTarget}`);
  };

  const handleBatchDelete = async () => {
    if (selectedIds.size === 0) return;
    const count = selectedIds.size;
    const nextRules = rules.filter((r) => !selectedIds.has(r.id));
    setSelectedIds(new Set());
    await onSaveTemplateWithUndo(
      template,
      { ...template, rules: nextRules },
      `已删除 ${count} 条规则`,
    );
  };

  const handleSaveFormRules = async (entries: RuleEntry[], isEdit: boolean) => {
    if (isEdit && entries[0]) {
      const updated = entries[0];
      const nextRules = rules.map((r) => (r.id === updated.id ? updated : r));
      const ok = await updateRules(nextRules);
      if (ok) onNotify('规则已更新');
      return;
    }
    const nonMatch = entries.filter((r) => r.type.toUpperCase() !== 'MATCH');
    const matchRules = entries.filter((r) => r.type.toUpperCase() === 'MATCH');
    const nextRules = [...nonMatch, ...rules, ...matchRules];
    const ok = await updateRules(nextRules);
    if (ok) onNotify(`已添加 ${entries.length} 条规则`);
  };

  return (
    <div className="space-y-3.5 pb-14">
      {/* Toolbar */}
      <div className="cb-card px-4 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
            <select
              value={template.id}
              onChange={(e) => onSelectTemplateId(e.target.value)}
              className="cb-input h-8 px-2.5 text-[13px] font-semibold max-w-[200px]"
            >
              {snapshot.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.rules.length})
                </option>
              ))}
            </select>

            <div className="relative flex-1 min-w-[180px] max-w-[300px]">
              <Search className="w-3.5 h-3.5 text-[#6F8588] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索内容 / 目标"
                className="cb-input w-full h-8 pl-8 pr-2.5 text-[12.5px]"
              />
            </div>

            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="cb-input h-8 px-2 text-[12.5px]"
            >
              {presentTypes.map((t) => (
                <option key={t} value={t}>
                  {t === '全部' ? '全部类型' : t}
                </option>
              ))}
            </select>

            {orphanCount > 0 && (
              <button
                type="button"
                onClick={() => setOnlyOrphan((v) => !v)}
                className={`h-8 px-2.5 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1 transition-colors ${
                  onlyOrphan
                    ? 'cb-badge-rose font-semibold'
                    : 'bg-[#F4DFE0]/60 border-[#E3B9BC] text-[#AA303B] hover:bg-[#F4DFE0]'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>异常 ({orphanCount})</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="h-8 px-3.5 cb-btn-primary text-[12.5px] font-medium inline-flex items-center gap-1 shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加规则</span>
          </button>
        </div>

        {/* Target Filter Chips */}
        {targetCounts.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTargetFilter('全部')}
              className={`h-6 px-2.5 rounded-md border text-[11.5px] font-medium transition-colors ${
                targetFilter === '全部'
                  ? 'cb-badge-jade font-semibold'
                  : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366] hover:text-[#1B2C2E]'
              }`}
            >
              全部 ({rules.length})
            </button>
            {targetCounts.map(([t, cnt]) => (
              <button
                key={t}
                type="button"
                onClick={() => setTargetFilter(t)}
                className={`h-6 px-2.5 rounded-md border text-[11.5px] font-medium transition-colors ${
                  targetFilter === t
                    ? 'cb-badge-jade font-semibold'
                    : !validTargetSet.has(t)
                      ? 'bg-[#F4DFE0]/65 border-[#E3B9BC] text-[#AA303B]'
                      : 'bg-[#E8EEED] border-[#C4D2D0] text-[#4C6366] hover:text-[#1B2C2E]'
                }`}
              >
                {t} ({cnt})
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Rules Table */}
      <div className="cb-card overflow-hidden">
        {visibleRules.length === 0 ? (
          <div className="py-12 text-center text-[13px] text-[#6F8588]">
            暂无匹配规则
          </div>
        ) : (
          <div className="overflow-x-auto">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#C4D2D0] bg-[#E8EEED] text-[12px] font-semibold text-[#4C6366]">
                    <th className="py-2.5 pl-3.5 pr-1.5 w-9">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAllVisible}
                        className="w-3.5 h-3.5 accent-[#0F766E] cursor-pointer"
                      />
                    </th>
                    <th className="py-2.5 px-1 w-7" />
                    <th className="py-2.5 px-2 w-14">状态</th>
                    <th className="py-2.5 px-2 w-36">类型</th>
                    <th className="py-2.5 px-2">匹配内容</th>
                    <th className="py-2.5 px-2 w-48">目标策略组</th>
                    <th className="py-2.5 pr-3.5 pl-2 w-20 text-right">操作</th>
                  </tr>
                </thead>
                <SortableContext
                  items={visibleRules.map((r) => r.id)}
                  strategy={verticalListSortingStrategy}
                >
                  <tbody>
                    {visibleRules.map((rule) => (
                      <SortableRuleRow
                        key={rule.id}
                        rule={rule}
                        canDrag={canDrag}
                        selected={selectedIds.has(rule.id)}
                        isOrphan={rule.enabled && !validTargetSet.has(rule.target)}
                        targetOptions={targetOptions}
                        onToggleSelect={handleToggleSelect}
                        onToggleEnabled={(id) => {
                          const next = rules.map((r) =>
                            r.id === id ? { ...r, enabled: !r.enabled } : r,
                          );
                          void updateRules(next);
                        }}
                        onChangeTarget={(id, nextTarget) => {
                          const next = rules.map((r) =>
                            r.id === id ? { ...r, target: nextTarget } : r,
                          );
                          void updateRules(next);
                        }}
                        onEdit={(r) => setEditingRule(r)}
                        onDelete={handleDeleteOne}
                      />
                    ))}
                  </tbody>
                </SortableContext>
              </table>
            </DndContext>
          </div>
        )}

        {filteredRules.length > visibleLimit && (
          <div className="px-4 py-2.5 border-t border-[#C4D2D0] bg-[#E8EEED] flex items-center justify-between text-[12.5px] text-[#4C6366]">
            <span>
              已显示 {visibleRules.length} / {filteredRules.length} 条
            </span>
            <button
              type="button"
              onClick={() => setVisibleLimit((v) => v + PAGE_STEP)}
              className="h-7 px-3 cb-btn-secondary text-[12px] font-medium"
            >
              显示更多
            </button>
          </div>
        )}
      </div>

      {/* Sticky Batch Action Bar */}
      {selectedIds.size > 0 && (
        <div className="sticky bottom-3 z-20 cb-card px-4 py-2.5 border-[#9AC4BD] bg-[#F3F6F6]/95 backdrop-blur flex flex-wrap items-center justify-between gap-2.5 shadow-lg">
          <span className="text-[13px] font-semibold text-[#0B5A54]">
            已选 {selectedIds.size} 条
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleBatchToggle(true)}
              className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium"
            >
              启用
            </button>
            <button
              type="button"
              onClick={() => void handleBatchToggle(false)}
              className="h-7 px-2.5 cb-btn-secondary text-[12px] font-medium"
            >
              停用
            </button>
            <div className="inline-flex items-center gap-1.5">
              <select
                value={batchTarget}
                onChange={(e) => setBatchTarget(e.target.value)}
                className="cb-input h-7 px-2 text-[12px] max-w-[160px]"
              >
                {targetOptions.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleBatchTarget()}
                className="h-7 px-2.5 cb-btn-primary text-[12px] font-medium"
              >
                应用目标
              </button>
            </div>
            <button
              type="button"
              onClick={() => void handleBatchDelete()}
              className="h-7 px-2.5 rounded-lg border border-[#E3B9BC] bg-[#F4DFE0] text-[#AA303B] text-[12px] font-medium hover:bg-[#FADCDD]"
            >
              删除
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="h-7 px-2.5 cb-btn-ghost text-[12px]"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Add / Edit Rule Modal */}
      {(addOpen || editingRule) && (
        <RuleFormModal
          initial={editingRule}
          targetOptions={targetOptions}
          onSaveRules={handleSaveFormRules}
          onClose={() => {
            setAddOpen(false);
            setEditingRule(null);
          }}
        />
      )}
    </div>
  );
};
