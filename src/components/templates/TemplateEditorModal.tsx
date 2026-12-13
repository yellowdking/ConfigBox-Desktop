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
import { GripVertical, Plus, Trash2 } from 'lucide-react';
import {
  formatClashRule,
  shortId,
  type ConfigTemplate,
  type ProxyGroupEntry,
  type RuleEntry,
} from '../../types';
import { ModalShell } from '../common/ModalShell';

const GROUP_TYPES = [
  { key: 'select', label: '手动选择' },
  { key: 'url-test', label: '自动测速' },
  { key: 'fallback', label: '故障转移' },
  { key: 'load-balance', label: '负载均衡' },
  { key: 'smart', label: '智能选择' },
] as const;

const PROBE_TYPES = new Set(['url-test', 'fallback', 'load-balance', 'smart']);

const QUICK_EMOJIS = ['🚀', '♻️', '🤖', '📺', '🏠', '🎯', '🇭🇰', '🇯🇵', '🇸🇬', '🇺🇸', '🇹🇼', '🌍'];

const REGION_REGEX_PRESETS = [
  { label: '香港', regex: '香港|HK|Hong\\s*Kong|HKG' },
  { label: '日本', regex: '日本|JP|Japan|Tokyo|Osaka' },
  { label: '新加坡', regex: '新加坡|SG|Singapore|SGP' },
  { label: '美国', regex: '美国|US|USA|United\\s*States|LA|San' },
  { label: '台湾', regex: '台湾|TW|Taiwan|Taipei' },
];

function parseRuleLinesText(text: string): RuleEntry[] {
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
          target: parts[2],
          noResolve,
          enabled: true,
        };
      }
      if (parts.length === 3) {
        return {
          id: shortId(),
          type: parts[0],
          payload: parts[1],
          target: parts[2],
          noResolve: false,
          enabled: true,
        };
      }
      if (parts.length === 2) {
        return {
          id: shortId(),
          type: parts[0],
          payload: '',
          target: parts[1],
          noResolve: false,
          enabled: true,
        };
      }
      return {
        id: shortId(),
        type: 'MATCH',
        payload: '',
        target: parts[0] || 'DIRECT',
        noResolve: false,
        enabled: true,
      };
    });
}

function SortableTemplateGroupCard({
  group,
  otherGroupNames,
  onChange,
  onDelete,
}: {
  group: ProxyGroupEntry;
  otherGroupNames: string[];
  onChange: (next: ProxyGroupEntry) => void;
  onDelete: () => void;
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
    opacity: isDragging ? 0.6 : 1,
  };

  const isProbe = PROBE_TYPES.has(group.type);
  const staticCandidates = useMemo(
    () => [...otherGroupNames, 'DIRECT', 'REJECT'],
    [otherGroupNames],
  );

  const toggleStaticMember = (member: string) => {
    const exists = group.proxies.includes(member);
    const nextProxies = exists
      ? group.proxies.filter((m) => m !== member)
      : [...group.proxies, member];
    onChange({ ...group, proxies: nextProxies });
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="bg-white border border-[#DCE7E5] rounded-xl p-3.5 space-y-2.5"
    >
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          {...attributes}
          {...listeners}
          className="w-6 h-7 flex items-center justify-center text-[#7F979A] hover:text-[#132628] cursor-grab active:cursor-grabbing shrink-0"
        >
          <GripVertical className="w-4 h-4" />
        </button>

        <input
          type="text"
          value={group.name}
          onChange={(e) => onChange({ ...group, name: e.target.value })}
          placeholder="策略组名称"
          className="h-8 flex-1 min-w-[160px] px-2.5 cb-input text-[13px] font-medium"
        />

        <select
          value={group.type}
          onChange={(e) => {
            const nextType = e.target.value;
            onChange({
              ...group,
              type: nextType,
              url: PROBE_TYPES.has(nextType)
                ? group.url || 'https://www.gstatic.com/generate_204'
                : null,
              interval: PROBE_TYPES.has(nextType) ? group.interval || 300 : null,
            });
          }}
          className="h-8 px-2.5 cb-input text-[12.5px]"
        >
          {GROUP_TYPES.map((gt) => (
            <option key={gt.key} value={gt.key}>
              {gt.label} ({gt.key})
            </option>
          ))}
        </select>

        <label className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg bg-[#F7FAFA] border border-[#DCE7E5] text-[12px] text-[#132628] cursor-pointer shrink-0">
          <input
            type="checkbox"
            checked={group.includeAllNodes}
            onChange={(e) =>
              onChange({ ...group, includeAllNodes: e.target.checked })
            }
            className="accent-[#0F766E]"
          />
          <span>自动注入节点</span>
        </label>

        <button
          type="button"
          onClick={onDelete}
          title="删除策略组"
          className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[#7F979A] hover:text-[#B83742] hover:bg-[#FDEFEF] shrink-0"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Quick Emoji Row */}
      <div className="flex items-center gap-1 flex-wrap pl-8">
        {QUICK_EMOJIS.map((em) => (
          <button
            key={em}
            type="button"
            onClick={() => {
              const rest = group.name
                .replace(/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D\u{1F1E6}-\u{1F1FF}]+\s*/u, '')
                .trimStart();
              onChange({ ...group, name: rest ? `${em} ${rest}` : `${em} ` });
            }}
            className="w-6 h-6 rounded hover:bg-[#EDF4F3] text-[14px] flex items-center justify-center"
          >
            {em}
          </button>
        ))}
      </div>

      {/* Filter Regex + Probe Params */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pl-8">
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-1 flex-wrap">
            <span className="text-[11.5px] text-[#4C6467]">正则筛选节点</span>
            <div className="flex items-center gap-1">
              {REGION_REGEX_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() =>
                    onChange({
                      ...group,
                      includeAllNodes: true,
                      filterRegex: p.regex,
                    })
                  }
                  className="px-1.5 py-0.5 rounded bg-[#EDF4F3] hover:bg-[#E4F3F0] text-[11px] text-[#4C6467] hover:text-[#0D615A]"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          <input
            type="text"
            value={group.filterRegex}
            onChange={(e) => onChange({ ...group, filterRegex: e.target.value })}
            placeholder="例如：香港|HK（留空则按上方勾选）"
            className="w-full h-8 px-2.5 cb-input font-mono text-[12px]"
          />
        </div>

        <div className="space-y-1">
          <span className="text-[11.5px] text-[#4C6467]">组级前置中转</span>
          <select
            value={group.dialerProxyGroup ?? ''}
            onChange={(e) =>
              onChange({
                ...group,
                dialerProxyGroup: e.target.value || null,
              })
            }
            className="w-full h-8 px-2.5 cb-input text-[12px]"
          >
            <option value="">不设中转</option>
            {otherGroupNames.map((gn) => (
              <option key={gn} value={gn}>
                {gn}
              </option>
            ))}
          </select>
        </div>
      </div>

      {isProbe && (
        <div className="grid grid-cols-3 gap-2 pl-8">
          <input
            type="text"
            value={group.url ?? 'https://www.gstatic.com/generate_204'}
            onChange={(e) => onChange({ ...group, url: e.target.value })}
            placeholder="测速 URL"
            className="col-span-2 h-8 px-2.5 cb-input font-mono text-[11.5px]"
          />
          <input
            type="text"
            value={String(group.interval ?? 300)}
            onChange={(e) =>
              onChange({
                ...group,
                interval: Math.max(60, Number(e.target.value.replace(/\D/g, '')) || 300),
              })
            }
            placeholder="间隔(秒)"
            className="h-8 px-2.5 cb-input font-mono text-[11.5px]"
          />
        </div>
      )}

      {/* Static Members */}
      <div className="pl-8 flex items-center gap-1.5 flex-wrap">
        <span className="text-[11.5px] text-[#7F979A]">静态成员：</span>
        {staticCandidates.map((m) => {
          const active = group.proxies.includes(m);
          return (
            <button
              key={m}
              type="button"
              onClick={() => toggleStaticMember(m)}
              className={`px-2 py-0.5 rounded-md text-[11.5px] border transition-colors ${
                active
                  ? 'cb-badge-jade font-medium'
                  : 'bg-[#F7FAFA] border-[#DCE7E5] text-[#4C6467] hover:text-[#132628]'
              }`}
            >
              {m}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function TemplateEditorModal({
  initial,
  onClose,
  onSave,
}: {
  initial: ConfigTemplate;
  onClose: () => void;
  onSave: (tpl: ConfigTemplate) => Promise<boolean>;
}) {
  const [tab, setTab] = useState<'visual' | 'yaml'>('visual');
  const [name, setName] = useState(initial.name);
  const [baseConfigYaml, setBaseConfigYaml] = useState(initial.baseConfigYaml);
  const [groups, setGroups] = useState<ProxyGroupEntry[]>(initial.proxyGroups);
  const [ruleProvidersYaml, setRuleProvidersYaml] = useState(
    initial.ruleProvidersYaml,
  );
  const [rules, setRules] = useState<RuleEntry[]>(initial.rules);
  const [rulesText, setRulesText] = useState(() =>
    initial.rules.map(formatClashRule).join('\n'),
  );
  const [saving, setSaving] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const handleGroupDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const oldIdx = groups.findIndex((g) => g.id === active.id);
    const newIdx = groups.findIndex((g) => g.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    setGroups((prev) => arrayMove(prev, oldIdx, newIdx));
  };

  const addGroup = () => {
    setGroups((prev) => [
      ...prev,
      {
        id: shortId(),
        name: '🏠 新建策略组',
        type: 'select',
        proxies: ['DIRECT'],
        url: null,
        interval: null,
        rawYaml: '',
        enabled: true,
        includeAllNodes: true,
        filterRegex: '',
        excludeRegex: '',
        dialerProxyGroup: null,
      },
    ]);
  };

  const handleSwitchTab = (nextTab: 'visual' | 'yaml') => {
    if (tab === 'yaml' && nextTab === 'visual') {
      setRules(parseRuleLinesText(rulesText));
    } else if (tab === 'visual' && nextTab === 'yaml') {
      setRulesText(rules.map(formatClashRule).join('\n'));
    }
    setTab(nextTab);
  };

  const handleSave = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      const finalRules =
        tab === 'yaml' ? parseRuleLinesText(rulesText) : rules;
      const ok = await onSave({
        ...initial,
        name: name.trim(),
        baseConfigYaml,
        proxyGroups: groups,
        rules: finalRules,
        ruleProvidersYaml,
      });
      if (ok) onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={initial.name ? `编辑模板 · ${initial.name}` : '编辑模板'}
      onClose={onClose}
      disabled={saving}
      maxWidthClass="max-w-4xl"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 cb-btn-ghost text-[13px] font-medium"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!name.trim() || saving}
            onClick={() => void handleSave()}
            className="h-9 px-5 cb-btn-primary text-[13px] font-medium"
          >
            {saving ? '保存中...' : '保存模板'}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-1 min-w-[220px]">
            <span className="text-[12.5px] font-medium text-[#4C6467] shrink-0">
              模板名称
            </span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-9 flex-1 max-w-xs px-3 cb-input text-[13px] font-medium"
            />
          </div>

          <div className="p-0.5 rounded-lg bg-[#EDF4F3] border border-[#DCE7E5] inline-flex">
            <button
              type="button"
              onClick={() => handleSwitchTab('visual')}
              className={`h-7 px-3 rounded-md text-[12.5px] transition-colors ${
                tab === 'visual'
                  ? 'bg-white text-[#0D615A] font-semibold shadow-sm'
                  : 'text-[#4C6467] hover:text-[#132628]'
              }`}
            >
              可视化编辑
            </button>
            <button
              type="button"
              onClick={() => handleSwitchTab('yaml')}
              className={`h-7 px-3 rounded-md text-[12.5px] transition-colors ${
                tab === 'yaml'
                  ? 'bg-white text-[#0D615A] font-semibold shadow-sm'
                  : 'text-[#4C6467] hover:text-[#132628]'
              }`}
            >
              YAML 源码
            </button>
          </div>
        </div>

        {tab === 'visual' ? (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-[#132628]">
                策略组骨架 ({groups.length})
              </span>
              <button
                type="button"
                onClick={addGroup}
                className="h-8 px-3 cb-btn-secondary text-[12px] font-medium inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5 text-[#0F766E]" />
                <span>添加策略组</span>
              </button>
            </div>

            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleGroupDragEnd}
            >
              <SortableContext
                items={groups.map((g) => g.id)}
                strategy={verticalListSortingStrategy}
              >
                <div className="space-y-2">
                  {groups.map((group) => (
                    <SortableTemplateGroupCard
                      key={group.id}
                      group={group}
                      otherGroupNames={groups
                        .filter((g) => g.id !== group.id)
                        .map((g) => g.name)}
                      onChange={(next) =>
                        setGroups((prev) =>
                          prev.map((g) => (g.id === group.id ? next : g)),
                        )
                      }
                      onDelete={() =>
                        setGroups((prev) => prev.filter((g) => g.id !== group.id))
                      }
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        ) : (
          <div className="space-y-3.5">
            <div>
              <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                基础配置 YAML（mixed-port / dns / tun 等）
              </label>
              <textarea
                rows={7}
                value={baseConfigYaml}
                onChange={(e) => setBaseConfigYaml(e.target.value)}
                className="w-full p-3 cb-input font-mono text-[12px] resize-y"
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                规则列表（每行一条：TYPE,PAYLOAD,TARGET）
              </label>
              <textarea
                rows={8}
                value={rulesText}
                onChange={(e) => setRulesText(e.target.value)}
                className="w-full p-3 cb-input font-mono text-[12px] resize-y"
              />
            </div>

            <div>
              <label className="block text-[12px] font-medium text-[#4C6467] mb-1">
                rule-providers YAML（可选）
              </label>
              <textarea
                rows={5}
                value={ruleProvidersYaml}
                onChange={(e) => setRuleProvidersYaml(e.target.value)}
                placeholder="例如：&#10;private:&#10;  type: http&#10;  behavior: domain&#10;  url: ..."
                className="w-full p-3 cb-input font-mono text-[12px] resize-y"
              />
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  );
}
