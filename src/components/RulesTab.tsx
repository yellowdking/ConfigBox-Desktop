import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  GitMerge,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { RuleEntry, RulesTabProps, SplitProfile } from '../types';
import { MixinModal } from './MixinModal';

const COMMON_RULE_TYPES = [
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
] as const;

const DEFAULT_BASE_YAML = [
  'mixed-port: 7890',
  'allow-lan: false',
  'mode: rule',
  'log-level: info',
  'ipv6: true',
  'unified-delay: true',
  'tcp-concurrent: true',
].join('\n');

const PAGE_STEP = 150;

function shortId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  }
  return Math.random().toString(36).slice(2, 10);
}

export function RulesTab({
  snapshot,
  onSaveProfile,
  onMixinRules,
  onNotify,
}: RulesTabProps) {
  const active = snapshot.activeProfile;
  const activeId = active?.meta.id ?? '';
  const rules = active?.rules ?? [];
  const proxyGroups = active?.proxyGroups ?? [];

  const [searchQuery, setSearchQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);
  const [editingRule, setEditingRule] = useState<RuleEntry | null>(null);
  const [isAddingNew, setIsAddingNew] = useState(false);
  const [showMixinModal, setShowMixinModal] = useState(false);

  useEffect(() => {
    setVisibleLimit(PAGE_STEP);
  }, [activeId, searchQuery]);

  const donorProfiles = useMemo(
    () =>
      snapshot.allProfiles.filter(
        (p) => p.meta.id !== activeId && p.rules.length > 0,
      ),
    [snapshot.allProfiles, activeId],
  );

  const availableTargets = useMemo(
    () =>
      Array.from(
        new Set([...proxyGroups.map((g) => g.name), 'DIRECT', 'REJECT']),
      ),
    [proxyGroups],
  );

  const enabledCount = useMemo(
    () => rules.filter((r) => r.enabled).length,
    [rules],
  );

  const filteredRules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter(
      (r) =>
        r.payload.toLowerCase().includes(q) ||
        r.target.toLowerCase().includes(q) ||
        r.type.toLowerCase().includes(q),
    );
  }, [rules, searchQuery]);

  const openAddRule = () => {
    setIsAddingNew(true);
    setEditingRule({
      id: shortId(),
      type: 'DOMAIN-SUFFIX',
      payload: '',
      target: availableTargets[0] ?? 'DIRECT',
      noResolve: false,
      enabled: true,
    });
  };

  const handleToggleRule = async (ruleId: string) => {
    if (!active) return;
    const nextRules = active.rules.map((r) =>
      r.id === ruleId ? { ...r, enabled: !r.enabled } : r,
    );
    await onSaveProfile({ ...active, rules: nextRules });
  };

  const handleMoveRule = async (ruleId: string, delta: -1 | 1) => {
    if (!active) return;
    const idx = active.rules.findIndex((r) => r.id === ruleId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= active.rules.length) return;
    const nextRules = [...active.rules];
    const [moved] = nextRules.splice(idx, 1);
    nextRules.splice(targetIdx, 0, moved);
    await onSaveProfile({ ...active, rules: nextRules });
  };

  const handleDeleteRule = async (ruleId: string) => {
    if (!active) return;
    const nextRules = active.rules.filter((r) => r.id !== ruleId);
    await onSaveProfile({ ...active, rules: nextRules });
    onNotify('已删除规则');
  };

  const handleSaveRule = async (saved: RuleEntry, creating: boolean) => {
    if (!active) {
      const now = Date.now();
      const blankWithRule: SplitProfile = {
        meta: {
          id: shortId(),
          name: '自建配置',
          subscriptionUrl: '',
          alias: '',
          createdAt: now,
          updatedAt: now,
          nodeCount: 0,
          groupCount: 0,
          ruleCount: 1,
          relayBoundCount: 0,
          subscriptionCount: 0,
          isComposed: false,
          baseProfileName: '',
          subscriptionUserinfo: '',
        },
        baseConfigYaml: DEFAULT_BASE_YAML,
        proxies: [],
        proxyGroups: [],
        rules: [saved],
        ruleProvidersYaml: '',
        nodeSubscriptions: [],
      };
      await onSaveProfile(blankWithRule);
      onNotify('已添加规则');
      return;
    }

    if (creating) {
      const nextRules = [...active.rules];
      if (saved.type.toUpperCase() === 'MATCH') {
        nextRules.push(saved);
      } else {
        const matchIdx = nextRules.findIndex(
          (r) => r.type.toUpperCase() === 'MATCH',
        );
        if (matchIdx >= 0) {
          nextRules.splice(matchIdx, 0, saved);
        } else {
          nextRules.push(saved);
        }
      }
      await onSaveProfile({ ...active, rules: nextRules });
      onNotify('已添加规则');
      return;
    }

    const nextRules = active.rules.map((r) => (r.id === saved.id ? saved : r));
    await onSaveProfile({ ...active, rules: nextRules });
    onNotify('已保存规则');
  };

  const isFiltered = searchQuery.trim().length > 0;

  return (
    <div className="space-y-3">
      {/* Search Card */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-3.5">
        <div className="relative">
          <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索域名、IP、规则类型或目标策略组..."
            className="w-full h-9 pl-9 pr-8 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0F172A] placeholder:text-[#64748B] focus:outline-none focus:border-[#0284C7] focus:bg-white transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-[#64748B]">
          共 {rules.length} 条规则（启用 {enabledCount} 条）
          {isFiltered ? ` · 匹配 ${filteredRules.length} 条` : ''}
        </span>

        <div className="flex items-center gap-2">
          {donorProfiles.length > 0 && (
            <button
              type="button"
              onClick={() => setShowMixinModal(true)}
              className="h-8 px-3 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#0F172A] inline-flex items-center gap-1.5 transition-colors"
            >
              <GitMerge className="w-3.5 h-3.5 text-[#0284C7]" />
              <span>从配置池混入</span>
            </button>
          )}

          <button
            type="button"
            onClick={openAddRule}
            className="h-8 px-3.5 rounded-lg bg-[#0284C7] hover:bg-[#0369A1] text-white text-[12px] font-medium inline-flex items-center gap-1 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加规则</span>
          </button>
        </div>
      </div>

      {/* Rule Cards List */}
      {rules.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 flex flex-col items-start gap-3">
          <div className="text-[15px] font-semibold text-[#0F172A]">
            暂无分流规则
          </div>
          <button
            type="button"
            onClick={openAddRule}
            className="h-9 px-4 rounded-xl bg-[#0284C7] hover:bg-[#0369A1] text-white text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>添加规则</span>
          </button>
        </div>
      ) : filteredRules.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 text-center text-[13px] text-[#64748B]">
          无匹配规则
        </div>
      ) : (
        <div className="space-y-2">
          {filteredRules.slice(0, visibleLimit).map((rule, idx) => (
            <div
              key={rule.id}
              onClick={() => {
                setIsAddingNew(false);
                setEditingRule(rule);
              }}
              className={`bg-white border border-[#E2E8F0] hover:border-slate-300 rounded-xl px-4 py-3 flex items-center justify-between gap-3 cursor-pointer transition-all ${
                rule.enabled ? '' : 'opacity-55'
              }`}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="px-2 py-0.5 rounded bg-[#E0F2FE] text-[#0284C7] font-mono text-[10px] font-semibold shrink-0">
                    {rule.type}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-[#ECFDF5] text-[#059669] text-[11px] font-medium truncate max-w-[260px]">
                    → {rule.target}
                  </span>
                </div>

                {rule.payload.trim() !== '' && (
                  <div className="font-mono text-[12px] text-[#64748B] truncate">
                    {rule.payload}
                    {rule.noResolve ? '  [no-resolve]' : ''}
                  </div>
                )}
              </div>

              {/* Right Controls */}
              <div
                className="flex items-center gap-1 shrink-0"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  role="switch"
                  aria-checked={rule.enabled}
                  onClick={() => void handleToggleRule(rule.id)}
                  title={rule.enabled ? '停用规则' : '启用规则'}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors mr-1.5 ${
                    rule.enabled ? 'bg-[#059669]' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                      rule.enabled ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>

                {!isFiltered && (
                  <>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => void handleMoveRule(rule.id, -1)}
                      title="上移"
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                    >
                      <ArrowUp className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === rules.length - 1}
                      onClick={() => void handleMoveRule(rule.id, 1)}
                      title="下移"
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                    >
                      <ArrowDown className="w-4 h-4" />
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => void handleDeleteRule(rule.id)}
                  title="删除规则"
                  className="w-7 h-7 rounded-lg flex items-center justify-center text-[#DC2626] hover:bg-[#FEE2E2]/60 transition-colors"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}

          {filteredRules.length > visibleLimit && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setVisibleLimit((v) => v + PAGE_STEP)}
                className="flex-1 py-2.5 rounded-xl bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[13px] font-medium text-[#0284C7] transition-colors"
              >
                加载更多（已显示 {visibleLimit} / {filteredRules.length}）
              </button>
              {filteredRules.length - visibleLimit > PAGE_STEP && (
                <button
                  type="button"
                  onClick={() => setVisibleLimit(filteredRules.length)}
                  className="px-4 py-2.5 rounded-xl bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[13px] font-medium text-[#64748B] hover:text-[#0F172A] transition-colors"
                >
                  显示全部
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Mixin Modal */}
      {showMixinModal && donorProfiles.length > 0 && (
        <MixinModal
          mode="rules"
          donorProfiles={donorProfiles}
          onClose={() => setShowMixinModal(false)}
          onConfirm={async (donorId, _groupNames, ruleIds) => {
            await onMixinRules(donorId, ruleIds);
          }}
        />
      )}

      {/* Rule Edit Modal */}
      {editingRule && (
        <RuleEditModal
          initial={editingRule}
          isNew={isAddingNew}
          availableTargets={availableTargets}
          onClose={() => setEditingRule(null)}
          onSave={async (saved) => {
            const creating = isAddingNew;
            setEditingRule(null);
            await handleSaveRule(saved, creating);
          }}
        />
      )}
    </div>
  );
}

function RuleEditModal({
  initial,
  isNew,
  availableTargets,
  onClose,
  onSave,
}: {
  initial: RuleEntry;
  isNew: boolean;
  availableTargets: string[];
  onClose: () => void;
  onSave: (saved: RuleEntry) => Promise<void>;
}) {
  const [type, setType] = useState(initial.type || 'DOMAIN-SUFFIX');
  const [payload, setPayload] = useState(initial.payload);
  const [target, setTarget] = useState(initial.target || 'DIRECT');
  const [noResolve, setNoResolve] = useState(initial.noResolve);

  const isMatch = type.toUpperCase() === 'MATCH';
  const canSave =
    target.trim().length > 0 && (isMatch || payload.trim().length > 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-2xl shadow-xl flex flex-col max-h-[86vh] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0F172A]">
            {isNew ? '添加规则' : '编辑规则'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#64748B] hover:text-[#0F172A]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {/* Rule Type Pills */}
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#64748B]">
              规则类型
            </div>
            <div className="flex flex-wrap gap-1.5">
              {COMMON_RULE_TYPES.map((ruleType) => {
                const sel = type.toUpperCase() === ruleType;
                return (
                  <button
                    key={ruleType}
                    type="button"
                    onClick={() => setType(ruleType)}
                    className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-semibold border transition-colors ${
                      sel
                        ? 'bg-[#E0F2FE] text-[#0284C7] border-[#0284C7]'
                        : 'bg-[#F8FAFC] text-[#0F172A] border-[#E2E8F0] hover:border-slate-300'
                    }`}
                  >
                    {ruleType}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Payload */}
          {!isMatch && (
            <div className="space-y-1">
              <label className="text-[12px] font-medium text-[#64748B]">
                匹配内容
              </label>
              <input
                type="text"
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
                placeholder="openai.com / 192.168.0.0/16 / CN"
                className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[13px] text-[#0F172A] placeholder:text-[#64748B]/60 focus:outline-none focus:border-[#0284C7] focus:bg-white"
              />
            </div>
          )}

          {/* Target Chips + Input */}
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#64748B]">
              目标策略
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
              {availableTargets.map((candidate) => {
                const sel = target === candidate;
                return (
                  <button
                    key={candidate}
                    type="button"
                    onClick={() => setTarget(candidate)}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                      sel
                        ? 'bg-[#ECFDF5] text-[#059669] border-[#059669]'
                        : 'bg-[#F8FAFC] text-[#0F172A] border-[#E2E8F0] hover:border-slate-300'
                    }`}
                  >
                    {candidate}
                  </button>
                );
              })}
            </div>
            <input
              type="text"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="目标策略名"
              className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0F172A] placeholder:text-[#64748B]/60 focus:outline-none focus:border-[#0284C7] focus:bg-white"
            />
          </div>

          {/* no-resolve Switch */}
          {!isMatch && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-between">
              <span className="text-[13px] font-medium text-[#0F172A]">
                附加 no-resolve
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={noResolve}
                onClick={() => setNoResolve((v) => !v)}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors ${
                  noResolve ? 'bg-[#059669]' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                    noResolve ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#64748B] hover:text-[#0F172A]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canSave}
            onClick={() =>
              void onSave({
                ...initial,
                type: type.trim(),
                payload: isMatch ? '' : payload.trim(),
                target: target.trim(),
                noResolve: isMatch ? false : noResolve,
              })
            }
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-45 transition-colors"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
