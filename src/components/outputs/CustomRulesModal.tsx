import React, { useMemo, useState } from 'react';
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
import { Check, Edit3, GripVertical, Plus, Search, X } from 'lucide-react';
import { shortId, type RuleEntry } from '../../types';
import { ModalShell } from '../common/ModalShell';

export const CUSTOM_RULE_ID_PREFIX = 'custom_';

export function ensureCustomRuleId(id?: string): string {
  return id && id.startsWith(CUSTOM_RULE_ID_PREFIX)
    ? id
    : `${CUSTOM_RULE_ID_PREFIX}${shortId()}`;
}

export const RULE_TYPES = [
  'DOMAIN-SUFFIX',
  'DOMAIN',
  'DOMAIN-KEYWORD',
  'IP-CIDR',
  'IP-CIDR6',
  'GEOIP',
  'GEOSITE',
  'PROCESS-NAME',
  'DST-PORT',
  'RULE-SET',
  'MATCH',
] as const;

const RULE_TYPE_SET = new Set<string>(RULE_TYPES);
const NO_RESOLVE_TYPES = new Set(['IP-CIDR', 'IP-CIDR6', 'GEOIP', 'RULE-SET']);
const BUILTIN_TARGETS = ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS'];

function payloadPlaceholder(ruleType: string): string {
  switch (ruleType) {
    case 'IP-CIDR':
      return '192.168.1.0/24';
    case 'IP-CIDR6':
      return 'fc00::/7';
    case 'GEOIP':
      return 'CN';
    case 'GEOSITE':
      return 'cn';
    case 'PROCESS-NAME':
      return 'chrome.exe';
    case 'DST-PORT':
      return '443';
    case 'RULE-SET':
      return 'ruleset';
    default:
      return 'example.com';
  }
}

export function parseBatchCustomRules(
  text: string,
  fallbackTarget: string,
): RuleEntry[] {
  const results: RuleEntry[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let clean = rawLine.trim();
    if (!clean || clean.startsWith('#') || /^rules\s*:$/i.test(clean)) {
      continue;
    }
    clean = clean.replace(/^-\s*/, '').trim().replace(/^['"]|['"]$/g, '').trim();
    if (!clean) continue;

    const parts = clean.split(',').map((s) => s.trim());
    let type = 'DOMAIN-SUFFIX';
    let payload = '';
    let target = fallbackTarget;
    let noResolve = false;

    if (parts.length >= 4) {
      type = parts[0].toUpperCase();
      payload = parts[1];
      target = parts[2] || fallbackTarget;
      noResolve = parts.slice(3).some((p) => p.toLowerCase() === 'no-resolve');
    } else if (parts.length === 3) {
      type = parts[0].toUpperCase();
      payload = parts[1];
      target = parts[2] || fallbackTarget;
    } else if (parts.length === 2) {
      const firstUpper = parts[0].toUpperCase();
      if (firstUpper === 'MATCH') {
        type = 'MATCH';
        payload = '';
        target = parts[1] || fallbackTarget;
      } else if (RULE_TYPE_SET.has(firstUpper)) {
        type = firstUpper;
        payload = parts[1];
        target = fallbackTarget;
      } else {
        type = 'DOMAIN-SUFFIX';
        payload = parts[0];
        target = parts[1] || fallbackTarget;
      }
    } else {
      const single = parts[0];
      if (/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(single)) {
        type = 'IP-CIDR';
        payload = single;
        noResolve = true;
      } else if (single.includes(':') && /\/\d{1,3}$/.test(single)) {
        type = 'IP-CIDR6';
        payload = single;
        noResolve = true;
      } else {
        type = 'DOMAIN-SUFFIX';
        payload = single;
      }
    }

    if (type !== 'MATCH' && !payload.trim()) continue;
    results.push({
      id: ensureCustomRuleId(),
      type,
      payload: type === 'MATCH' ? '' : payload.trim(),
      target: target.trim() || fallbackTarget,
      noResolve,
      enabled: true,
    });
  }
  return results;
}

function ruleIdentityKey(r: Pick<RuleEntry, 'type' | 'payload'>): string {
  const t = r.type.trim().toUpperCase();
  return t === 'MATCH' ? 'MATCH' : `${t}::${r.payload.trim()}`;
}

function mergeCustomRulesOnTop(
  existing: RuleEntry[],
  incoming: RuleEntry[],
): RuleEntry[] {
  const incomingKeys = new Set(incoming.map(ruleIdentityKey));
  const kept = existing.filter((r) => !incomingKeys.has(ruleIdentityKey(r)));
  const incomingMatch = incoming.filter(
    (r) => r.type.trim().toUpperCase() === 'MATCH',
  );
  const incomingNonMatch = incoming.filter(
    (r) => r.type.trim().toUpperCase() !== 'MATCH',
  );
  const keptMatch = kept.filter(
    (r) => r.type.trim().toUpperCase() === 'MATCH',
  );
  const keptNonMatch = kept.filter(
    (r) => r.type.trim().toUpperCase() !== 'MATCH',
  );
  const finalMatch =
    incomingMatch.length > 0
      ? [incomingMatch[incomingMatch.length - 1]]
      : keptMatch;
  return [...incomingNonMatch, ...keptNonMatch, ...finalMatch];
}

interface SortableCustomRuleRowProps {
  rule: RuleEntry;
  canDrag: boolean;
  targetOptions: string[];
  isValidTarget: boolean;
  isEditing: boolean;
  onToggleEnabled: () => void;
  onChangeTarget: (nextTarget: string) => void;
  onStartEdit: () => void;
  onSaveEdit: (next: RuleEntry) => void;
  onCancelEdit: () => void;
  onDelete: () => void;
}

const SortableCustomRuleRow: React.FC<SortableCustomRuleRowProps> = ({
  rule,
  canDrag,
  targetOptions,
  isValidTarget,
  isEditing,
  onToggleEnabled,
  onChangeTarget,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onDelete,
}) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: rule.id, disabled: !canDrag || isEditing });

  const [editType, setEditType] = useState(rule.type);
  const [editPayload, setEditPayload] = useState(rule.payload);
  const [editNoResolve, setEditNoResolve] = useState(rule.noResolve);

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.55 : 1,
  };

  const handleOpenEdit = () => {
    setEditType(rule.type);
    setEditPayload(rule.payload);
    setEditNoResolve(rule.noResolve);
    onStartEdit();
  };

  const handleConfirmEdit = () => {
    const cleanType = editType.trim().toUpperCase();
    const cleanPayload = cleanType === 'MATCH' ? '' : editPayload.trim();
    if (cleanType !== 'MATCH' && !cleanPayload) return;
    onSaveEdit({
      ...rule,
      type: cleanType,
      payload: cleanPayload,
      noResolve: NO_RESOLVE_TYPES.has(cleanType) ? editNoResolve : false,
    });
  };

  if (isEditing) {
    return (
      <div
        ref={setNodeRef}
        style={style}
        className="flex flex-wrap items-center gap-1.5 px-2.5 py-2 rounded-lg bg-[#F3F6F6] border border-[#0F766E]"
      >
        <select
          value={editType}
          onChange={(e) => setEditType(e.target.value)}
          className="cb-input h-7 px-1.5 text-[11.5px] font-mono shrink-0"
        >
          {RULE_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        {editType !== 'MATCH' && (
          <input
            type="text"
            autoFocus
            value={editPayload}
            onChange={(e) => setEditPayload(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleConfirmEdit();
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                onCancelEdit();
              }
            }}
            placeholder={payloadPlaceholder(editType)}
            className="cb-input flex-1 min-w-[140px] h-7 px-2 font-mono text-[12px]"
          />
        )}
        {NO_RESOLVE_TYPES.has(editType) && (
          <label className="inline-flex items-center gap-1 text-[11.5px] text-[#4C6366] shrink-0 select-none">
            <input
              type="checkbox"
              checked={editNoResolve}
              onChange={(e) => setEditNoResolve(e.target.checked)}
              className="accent-[#0F766E]"
            />
            <span>no-resolve</span>
          </label>
        )}
        <div className="flex items-center gap-1 ml-auto shrink-0">
          <button
            type="button"
            onClick={handleConfirmEdit}
            title="保存"
            className="h-7 w-7 rounded inline-flex items-center justify-center text-[#0F766E] hover:bg-[#D4E8E5]"
          >
            <Check className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onCancelEdit}
            title="取消"
            className="h-7 w-7 rounded inline-flex items-center justify-center text-[#6F8588] hover:text-[#1B2C2E] hover:bg-[#DCE5E4]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#F3F6F6] border border-[#C4D2D0] hover:border-[#A6B9B6]"
    >
      <span
        {...(canDrag ? attributes : {})}
        {...(canDrag ? listeners : {})}
        className={
          canDrag
            ? 'cursor-grab active:cursor-grabbing text-[#6F8588] hover:text-[#1B2C2E] shrink-0'
            : 'text-[#C4D2D0] shrink-0'
        }
      >
        <GripVertical className="w-3.5 h-3.5" />
      </span>

      <input
        type="checkbox"
        checked={rule.enabled}
        onChange={onToggleEnabled}
        className="accent-[#0F766E] shrink-0"
      />

      <span className="px-1.5 py-0.5 rounded bg-[#DCE5E4] text-[10.5px] font-mono text-[#4C6366] shrink-0">
        {rule.type}
      </span>

      <span
        className={`flex-1 min-w-0 font-mono text-[12px] truncate ${
          rule.enabled ? 'text-[#1B2C2E]' : 'text-[#6F8588] line-through'
        }`}
        title={rule.payload || '*'}
      >
        {rule.type.toUpperCase() === 'MATCH' ? '*' : rule.payload}
      </span>

      {rule.noResolve && (
        <span className="px-1.5 py-0.5 rounded bg-[#E8EEED] border border-[#C4D2D0] text-[10px] font-mono text-[#4C6366] shrink-0">
          no-resolve
        </span>
      )}

      <select
        value={rule.target}
        onChange={(e) => onChangeTarget(e.target.value)}
        className={`h-7 px-2 rounded-md border text-[12px] max-w-[155px] shrink-0 outline-none ${
          isValidTarget
            ? 'bg-[#E8EEED] border-[#C4D2D0] text-[#1B2C2E] focus:border-[#0F766E]'
            : 'bg-[#F2E7D3]/60 border-[#DFC69B] text-[#8F4C07]'
        }`}
      >
        {!targetOptions.includes(rule.target) && (
          <option value={rule.target}>{rule.target}</option>
        )}
        {targetOptions.map((t) => (
          <option key={t} value={t}>
            {t}
          </option>
        ))}
      </select>

      <button
        type="button"
        onClick={handleOpenEdit}
        title="编辑"
        className="h-6 w-6 rounded inline-flex items-center justify-center text-[#6F8588] hover:text-[#0F766E] hover:bg-[#D4E8E5] shrink-0"
      >
        <Edit3 className="w-3 h-3" />
      </button>

      <button
        type="button"
        onClick={onDelete}
        title="移除"
        className="h-6 w-6 rounded inline-flex items-center justify-center text-[#6F8588] hover:text-[#AA303B] hover:bg-[#F4DFE0] shrink-0"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};

export interface CustomRulesModalProps {
  rules: RuleEntry[];
  groupNames: string[];
  onChange: (nextRules: RuleEntry[]) => void;
  onClose: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export const CustomRulesModal: React.FC<CustomRulesModalProps> = ({
  rules,
  groupNames,
  onChange,
  onClose,
  onNotify,
}) => {
  const targetOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const name of [...groupNames, ...BUILTIN_TARGETS]) {
      const clean = name.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  }, [groupNames]);

  const validTargetSet = useMemo(() => new Set(targetOptions), [targetOptions]);

  const [addMode, setAddMode] = useState<'single' | 'batch'>('single');
  const [ruleType, setRuleType] = useState<string>('DOMAIN-SUFFIX');
  const [payload, setPayload] = useState('');
  const [target, setTarget] = useState<string>(
    () => groupNames[0] || 'DIRECT',
  );
  const [noResolve, setNoResolve] = useState(false);
  const [batchText, setBatchText] = useState('');
  const [search, setSearch] = useState('');
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const effectiveTarget = validTargetSet.has(target)
    ? target
    : targetOptions[0] || 'DIRECT';

  const handleAddSingle = () => {
    const cleanType = ruleType.trim().toUpperCase();
    const cleanPayload = cleanType === 'MATCH' ? '' : payload.trim();
    if (cleanType !== 'MATCH' && !cleanPayload) {
      onNotify('请填写匹配内容', true);
      return;
    }
    const nextRule: RuleEntry = {
      id: ensureCustomRuleId(),
      type: cleanType,
      payload: cleanPayload,
      target: effectiveTarget,
      noResolve: NO_RESOLVE_TYPES.has(cleanType) ? noResolve : false,
      enabled: true,
    };
    onChange(mergeCustomRulesOnTop(rules, [nextRule]));
    setPayload('');
  };

  const handleAddBatch = () => {
    const parsed = parseBatchCustomRules(batchText, effectiveTarget);
    if (parsed.length === 0) {
      onNotify('未识别到有效规则', true);
      return;
    }
    onChange(mergeCustomRulesOnTop(rules, parsed));
    setBatchText('');
    onNotify(`已添加 ${parsed.length} 条规则`);
  };

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter((r) =>
      `${r.type} ${r.payload} ${r.target}`.toLowerCase().includes(q),
    );
  }, [rules, search]);

  const canDrag = search.trim().length === 0;

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = rules.findIndex((r) => r.id === active.id);
    const newIdx = rules.findIndex((r) => r.id === over.id);
    if (oldIdx >= 0 && newIdx >= 0) {
      onChange(arrayMove(rules, oldIdx, newIdx));
    }
  };

  return (
    <ModalShell
      title="自定义规则"
      onClose={onClose}
      maxWidthClass="max-w-2xl"
      footer={
        <button
          type="button"
          onClick={onClose}
          className="h-8 px-4 cb-btn-primary text-[13px] font-medium"
        >
          完成
        </button>
      }
    >
      <div className="space-y-3.5">
        {/* Add panel */}
        <div className="cb-panel p-3 space-y-2.5">
          <div className="inline-flex p-0.5 rounded-lg bg-[#DCE5E4] border border-[#C4D2D0] gap-0.5">
            {(
              [
                { key: 'single' as const, label: '单条' },
                { key: 'batch' as const, label: '批量' },
              ]
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setAddMode(tab.key)}
                className={`px-3 py-1 rounded-md text-[12px] font-medium transition-colors ${
                  addMode === tab.key
                    ? 'bg-[#F3F6F6] text-[#0B5A54] font-semibold shadow-sm'
                    : 'text-[#4C6366] hover:text-[#1B2C2E]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {addMode === 'single' ? (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={ruleType}
                onChange={(e) => {
                  const next = e.target.value;
                  setRuleType(next);
                  setNoResolve(next === 'IP-CIDR' || next === 'IP-CIDR6' || next === 'GEOIP');
                }}
                className="cb-input h-8 px-2 text-[12px] font-mono shrink-0"
              >
                {RULE_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>

              {ruleType !== 'MATCH' && (
                <input
                  type="text"
                  value={payload}
                  onChange={(e) => setPayload(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddSingle();
                    }
                  }}
                  placeholder={payloadPlaceholder(ruleType)}
                  className="cb-input flex-1 min-w-[160px] h-8 px-2.5 font-mono text-[12.5px]"
                />
              )}

              <select
                value={effectiveTarget}
                onChange={(e) => setTarget(e.target.value)}
                className="cb-input h-8 px-2 text-[12px] max-w-[165px] shrink-0"
              >
                {targetOptions.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>

              {NO_RESOLVE_TYPES.has(ruleType) && (
                <label className="inline-flex items-center gap-1 text-[12px] text-[#4C6366] shrink-0 select-none">
                  <input
                    type="checkbox"
                    checked={noResolve}
                    onChange={(e) => setNoResolve(e.target.checked)}
                    className="accent-[#0F766E]"
                  />
                  <span>no-resolve</span>
                </label>
              )}

              <button
                type="button"
                onClick={handleAddSingle}
                className="h-8 px-3 cb-btn-primary text-[12px] font-medium inline-flex items-center gap-1 shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>添加</span>
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <textarea
                rows={4}
                value={batchText}
                onChange={(e) => setBatchText(e.target.value)}
                placeholder={
                  'DOMAIN-SUFFIX,example.com,DIRECT\nIP-CIDR,192.168.5.0/24,DIRECT,no-resolve\nexample.org'
                }
                className="cb-input w-full p-2.5 font-mono text-[12px] leading-relaxed"
              />
              <div className="flex items-center justify-end gap-2">
                <select
                  value={effectiveTarget}
                  onChange={(e) => setTarget(e.target.value)}
                  className="cb-input h-8 px-2 text-[12px] max-w-[180px]"
                >
                  {targetOptions.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleAddBatch}
                  className="h-8 px-3.5 cb-btn-primary text-[12px] font-medium shrink-0"
                >
                  批量添加
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Rule list */}
        <div className="space-y-2">
          {rules.length > 0 && (
            <div className="flex items-center justify-between gap-2">
              <div className="relative w-52">
                <Search className="w-3.5 h-3.5 text-[#6F8588] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索规则"
                  className="cb-input w-full h-7 pl-7 pr-2 text-[12px]"
                />
              </div>
              <div className="flex items-center gap-3 text-[12px]">
                <span className="text-[#6F8588] tabular-nums">
                  {rules.length} 条
                </span>
                <button
                  type="button"
                  onClick={() => onChange([])}
                  className="text-[#6F8588] hover:text-[#AA303B]"
                >
                  清空
                </button>
              </div>
            </div>
          )}

          <div className="max-h-[42vh] overflow-y-auto space-y-1.5 pr-0.5">
            {filteredRules.length === 0 ? (
              <div className="py-8 text-center text-[12.5px] text-[#6F8588]">
                {rules.length === 0 ? '暂无自定义规则' : '无匹配规则'}
              </div>
            ) : (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={handleDragEnd}
              >
                <SortableContext
                  items={filteredRules.map((r) => r.id)}
                  strategy={verticalListSortingStrategy}
                >
                  {filteredRules.map((rule) => (
                    <SortableCustomRuleRow
                      key={rule.id}
                      rule={rule}
                      canDrag={canDrag}
                      targetOptions={targetOptions}
                      isValidTarget={validTargetSet.has(rule.target)}
                      isEditing={editingRuleId === rule.id}
                      onToggleEnabled={() =>
                        onChange(
                          rules.map((r) =>
                            r.id === rule.id ? { ...r, enabled: !r.enabled } : r,
                          ),
                        )
                      }
                      onChangeTarget={(nextTarget) =>
                        onChange(
                          rules.map((r) =>
                            r.id === rule.id ? { ...r, target: nextTarget } : r,
                          ),
                        )
                      }
                      onStartEdit={() => setEditingRuleId(rule.id)}
                      onSaveEdit={(next) => {
                        onChange(
                          rules.map((r) => (r.id === next.id ? next : r)),
                        );
                        setEditingRuleId(null);
                      }}
                      onCancelEdit={() => setEditingRuleId(null)}
                      onDelete={() =>
                        onChange(rules.filter((r) => r.id !== rule.id))
                      }
                    />
                  ))}
                </SortableContext>
              </DndContext>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
};
