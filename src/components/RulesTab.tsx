import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Check,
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

const BUILTIN_TARGETS = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
  'COMPATIBLE',
  'GLOBAL',
]);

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

function parseRuleProviderNames(yamlText: string): string[] {
  if (!yamlText || !yamlText.trim()) return [];
  const rawLines = yamlText.split(/\r?\n/);
  const entries: Array<{ indent: number; key: string; hasInlineVal: boolean }> = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('-')) continue;
    const indent = raw.length - raw.trimStart().length;
    const m = raw.trimStart().match(/^([^:#][^:]*?)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].trim().replace(/^['"]|['"]$/g, '');
    const rest = m[2].replace(/#.*$/, '').trim();
    if (key) {
      entries.push({ indent, key, hasInlineVal: rest.length > 0 });
    }
  }
  if (entries.length === 0) return [];
  let targetIndent = Math.min(...entries.map((e) => e.indent));
  if (
    entries[0].indent === targetIndent &&
    entries[0].key === 'rule-providers' &&
    !entries[0].hasInlineVal
  ) {
    const subEntries = entries.slice(1);
    if (subEntries.length === 0) return [];
    targetIndent = Math.min(...subEntries.map((e) => e.indent));
    return Array.from(
      new Set(
        subEntries.filter((e) => e.indent === targetIndent).map((e) => e.key),
      ),
    );
  }
  return Array.from(
    new Set(entries.filter((e) => e.indent === targetIndent).map((e) => e.key)),
  );
}

interface RuleDiagnostics {
  targetDisabled: boolean;
  targetMissing: boolean;
  truncated: boolean;
}

export function RulesTab({
  snapshot,
  onSaveProfile,
  onSaveProfileWithUndo,
  onMixinRules,
  onNotify,
}: RulesTabProps) {
  const active = snapshot.activeProfile;
  const activeId = active?.meta.id ?? '';
  const rules = active?.rules ?? [];
  const proxyGroups = active?.proxyGroups ?? [];

  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('全部');
  const [targetFilter, setTargetFilter] = useState('全部目标');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);
  const [selectedRuleIds, setSelectedRuleIds] = useState<Set<string>>(new Set());
  const [editingRule, setEditingRule] = useState<RuleEntry | null>(null);
  const [isAddingNew, setIsAddingNew] = useState(false);
  const [showMixinModal, setShowMixinModal] = useState(false);
  const [showRetargetModal, setShowRetargetModal] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastClickedRuleIdRef = useRef<string | null>(null);

  useEffect(() => {
    setVisibleLimit(PAGE_STEP);
  }, [activeId, searchQuery, typeFilter, targetFilter]);

  useEffect(() => {
    setSelectedRuleIds(new Set());
    lastClickedRuleIdRef.current = null;
  }, [activeId]);

  useEffect(() => {
    const validIds = new Set(rules.map((r) => r.id));
    setSelectedRuleIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (validIds.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [rules]);

  useEffect(() => {
    if (editingRule || showMixinModal || showRetargetModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingRule, showMixinModal, showRetargetModal]);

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

  const ruleProviderNames = useMemo(
    () => parseRuleProviderNames(active?.ruleProvidersYaml ?? ''),
    [active?.ruleProvidersYaml],
  );

  const diagnosticsById = useMemo(() => {
    const enabledGroupNames = new Set(
      proxyGroups.filter((g) => g.enabled).map((g) => g.name),
    );
    const disabledGroupNames = new Set(
      proxyGroups.filter((g) => !g.enabled).map((g) => g.name),
    );
    const proxyNames = new Set((active?.proxies ?? []).map((n) => n.name));
    const hasProxyProviders = /^\s*proxy-providers\s*:/m.test(
      active?.baseConfigYaml ?? '',
    );
    const firstMatchIdx = rules.findIndex(
      (r) => r.enabled && r.type.toUpperCase() === 'MATCH',
    );

    const map = new Map<string, RuleDiagnostics>();
    rules.forEach((r, idx) => {
      const target = r.target.trim();
      const isSubRule = r.type.toUpperCase() === 'SUB-RULE';
      const targetDisabled = disabledGroupNames.has(target);
      const targetMissing =
        !targetDisabled &&
        !hasProxyProviders &&
        !isSubRule &&
        target !== '' &&
        !enabledGroupNames.has(target) &&
        !proxyNames.has(target) &&
        !BUILTIN_TARGETS.has(target);
      const truncated = firstMatchIdx >= 0 && idx > firstMatchIdx;
      map.set(r.id, { targetDisabled, targetMissing, truncated });
    });
    return map;
  }, [rules, proxyGroups, active?.proxies, active?.baseConfigYaml]);

  const hasAnyWarning = useMemo(
    () =>
      Array.from(diagnosticsById.values()).some(
        (d) => d.targetDisabled || d.targetMissing || d.truncated,
      ),
    [diagnosticsById],
  );

  const typeChips = useMemo(() => {
    const distinctTypes = Array.from(
      new Set(rules.map((r) => r.type.toUpperCase()).filter(Boolean)),
    );
    const list = ['全部'];
    if (hasAnyWarning) list.push('异常');
    list.push(...distinctTypes);
    return list;
  }, [rules, hasAnyWarning]);

  const targetChips = useMemo(() => {
    const distinctTargets = Array.from(
      new Set(rules.map((r) => r.target.trim()).filter(Boolean)),
    );
    if (distinctTargets.length <= 1) return [];
    return ['全部目标', ...distinctTargets];
  }, [rules]);

  const effectiveTypeFilter = typeChips.includes(typeFilter) ? typeFilter : '全部';
  const effectiveTargetFilter = targetChips.includes(targetFilter)
    ? targetFilter
    : '全部目标';

  const enabledCount = useMemo(
    () => rules.filter((r) => r.enabled).length,
    [rules],
  );

  const filteredRules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rules.filter((r) => {
      if (effectiveTypeFilter === '异常') {
        const diag = diagnosticsById.get(r.id);
        if (!diag || (!diag.targetDisabled && !diag.targetMissing && !diag.truncated)) {
          return false;
        }
      } else if (effectiveTypeFilter !== '全部') {
        if (r.type.toUpperCase() !== effectiveTypeFilter) return false;
      }

      if (effectiveTargetFilter !== '全部目标') {
        if (r.target.trim() !== effectiveTargetFilter) return false;
      }

      if (!q) return true;
      return (
        r.payload.toLowerCase().includes(q) ||
        r.target.toLowerCase().includes(q) ||
        r.type.toLowerCase().includes(q)
      );
    });
  }, [rules, searchQuery, effectiveTypeFilter, effectiveTargetFilter, diagnosticsById]);

  const isFiltered =
    searchQuery.trim().length > 0 ||
    effectiveTypeFilter !== '全部' ||
    effectiveTargetFilter !== '全部目标';

  const toggleRuleSelect = (ruleId: string, shiftKey: boolean) => {
    if (shiftKey && lastClickedRuleIdRef.current) {
      const a = filteredRules.findIndex((r) => r.id === lastClickedRuleIdRef.current);
      const b = filteredRules.findIndex((r) => r.id === ruleId);
      if (a >= 0 && b >= 0) {
        const [start, end] = a <= b ? [a, b] : [b, a];
        setSelectedRuleIds((prev) => {
          const next = new Set(prev);
          for (let i = start; i <= end; i += 1) {
            next.add(filteredRules[i].id);
          }
          return next;
        });
        lastClickedRuleIdRef.current = ruleId;
        return;
      }
    }
    setSelectedRuleIds((prev) => {
      const next = new Set(prev);
      if (next.has(ruleId)) next.delete(ruleId);
      else next.add(ruleId);
      return next;
    });
    lastClickedRuleIdRef.current = ruleId;
  };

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

  const handleMoveRule = async (
    ruleId: string,
    mode: 'up' | 'down' | 'top' | 'bottom',
  ) => {
    if (!active) return;
    const idx = active.rules.findIndex((r) => r.id === ruleId);
    if (idx < 0) return;
    const targetIdx =
      mode === 'top'
        ? 0
        : mode === 'bottom'
          ? active.rules.length - 1
          : mode === 'up'
            ? idx - 1
            : idx + 1;
    if (targetIdx < 0 || targetIdx >= active.rules.length || targetIdx === idx) {
      return;
    }
    const nextRules = [...active.rules];
    const [moved] = nextRules.splice(idx, 1);
    nextRules.splice(targetIdx, 0, moved);
    await onSaveProfile({ ...active, rules: nextRules });
  };

  const handleDeleteRule = async (ruleId: string) => {
    if (!active) return;
    const nextRules = active.rules.filter((r) => r.id !== ruleId);
    await onSaveProfileWithUndo(
      active,
      { ...active, rules: nextRules },
      '已删除规则',
    );
  };

  const handleBatchToggle = async (enabled: boolean) => {
    if (!active || selectedRuleIds.size === 0) return;
    const nextRules = active.rules.map((r) =>
      selectedRuleIds.has(r.id) ? { ...r, enabled } : r,
    );
    const ok = await onSaveProfile({ ...active, rules: nextRules });
    if (ok) {
      onNotify(
        `已${enabled ? '启用' : '停用'} ${selectedRuleIds.size} 条规则`,
      );
    }
  };

  const handleBatchRetarget = async (newTarget: string): Promise<boolean> => {
    if (!active || selectedRuleIds.size === 0 || !newTarget.trim()) return false;
    const cleanTarget = newTarget.trim();
    const nextRules = active.rules.map((r) =>
      selectedRuleIds.has(r.id) ? { ...r, target: cleanTarget } : r,
    );
    const ok = await onSaveProfile({ ...active, rules: nextRules });
    if (ok) {
      onNotify(`已修改 ${selectedRuleIds.size} 条规则策略`);
    }
    return ok;
  };

  const handleBatchDelete = async () => {
    if (!active || selectedRuleIds.size === 0) return;
    const count = selectedRuleIds.size;
    const nextRules = active.rules.filter((r) => !selectedRuleIds.has(r.id));
    const ok = await onSaveProfileWithUndo(
      active,
      { ...active, rules: nextRules },
      `已删除 ${count} 条规则`,
    );
    if (ok) {
      setSelectedRuleIds(new Set());
    }
  };

  const handleSaveRule = async (
    saved: RuleEntry,
    creating: boolean,
  ): Promise<boolean> => {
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
      const ok = await onSaveProfile(blankWithRule);
      if (ok) onNotify('已添加规则');
      return ok;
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
      const ok = await onSaveProfile({ ...active, rules: nextRules });
      if (ok) onNotify('已添加规则');
      return ok;
    }

    const nextRules = active.rules.map((r) => (r.id === saved.id ? saved : r));
    const ok = await onSaveProfile({ ...active, rules: nextRules });
    if (ok) onNotify('已保存规则');
    return ok;
  };

  return (
    <div className="space-y-3">
      {/* Search & Quick Filters Card */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl p-3.5 space-y-2.5">
        <div className="relative">
          <Search className="w-4 h-4 text-[#334B68] absolute left-3.5 inset-y-0 my-auto pointer-events-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索域名、IP、规则类型或目标策略组..."
            className="w-full h-9 pl-9 pr-8 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68] focus:outline-none focus:border-[#007AFF] focus:bg-white transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2 inset-y-0 my-auto h-6 w-6 flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {rules.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap gap-1.5">
              {typeChips.map((chip) => {
                const sel = effectiveTypeFilter === chip;
                const isWarn = chip === '异常';
                return (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => setTypeFilter(chip)}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                      sel
                        ? isWarn
                          ? 'bg-[#FEF3C7] text-[#D97706] border-[#D97706]'
                          : 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                        : isWarn
                          ? 'bg-[#FEF3C7]/40 text-[#D97706] border-[#FEF3C7] hover:border-[#D97706]/50'
                          : 'bg-[#F8FAFC] text-[#334B68] border-[#E2E8F0] hover:text-[#0B192E] hover:border-slate-300'
                    }`}
                  >
                    {chip}
                  </button>
                );
              })}
            </div>

            {targetChips.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {targetChips.map((chip) => {
                  const sel = effectiveTargetFilter === chip;
                  return (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => setTargetFilter(chip)}
                      className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                        sel
                          ? 'bg-[#ECFDF5] text-[#059669] border-[#059669]'
                          : 'bg-[#F8FAFC] text-[#334B68] border-[#E2E8F0] hover:text-[#0B192E] hover:border-slate-300'
                      }`}
                    >
                      {chip}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="text-[13px] font-medium text-[#334B68]">
            共 {rules.length} 条规则（启用 {enabledCount} 条）
            {isFiltered ? ` · 匹配 ${filteredRules.length} 条` : ''}
          </span>
          {filteredRules.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setSelectedRuleIds((prev) => {
                  const allSelected = filteredRules.every((r) => prev.has(r.id));
                  const next = new Set(prev);
                  if (allSelected) {
                    filteredRules.forEach((r) => next.delete(r.id));
                  } else {
                    filteredRules.forEach((r) => next.add(r.id));
                  }
                  return next;
                })
              }
              className="text-[12px] font-medium text-[#0062CC] hover:underline"
            >
              {filteredRules.every((r) => selectedRuleIds.has(r.id))
                ? '取消全选'
                : '全选筛选'}
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {donorProfiles.length > 0 && (
            <button
              type="button"
              onClick={() => setShowMixinModal(true)}
              className="h-8 px-3 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#0B192E] inline-flex items-center gap-1.5 transition-colors"
            >
              <GitMerge className="w-3.5 h-3.5 text-[#0062CC]" />
              <span>从配置池混入</span>
            </button>
          )}

          <button
            type="button"
            onClick={openAddRule}
            className="h-8 px-3.5 rounded-lg bg-[#007AFF] hover:bg-[#0062CC] text-white text-[12px] font-medium inline-flex items-center gap-1 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加规则</span>
          </button>
        </div>
      </div>

      {/* Rule Cards List */}
      {rules.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 flex flex-col items-start gap-3">
          <div className="text-[15px] font-semibold text-[#0B192E]">
            暂无分流规则
          </div>
          <button
            type="button"
            onClick={openAddRule}
            className="h-9 px-4 rounded-xl bg-[#007AFF] hover:bg-[#0062CC] text-white text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>添加规则</span>
          </button>
        </div>
      ) : filteredRules.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 text-center text-[13px] text-[#334B68]">
          无匹配规则
        </div>
      ) : (
        <div className={`space-y-2 ${selectedRuleIds.size > 0 ? 'pb-16' : ''}`}>
          {filteredRules.slice(0, visibleLimit).map((rule, idx) => {
            const diag = diagnosticsById.get(rule.id);
            const isSelected = selectedRuleIds.has(rule.id);

            return (
              <div
                key={rule.id}
                onClick={() => {
                  setIsAddingNew(false);
                  setEditingRule(rule);
                }}
                className={`bg-white rounded-xl px-4 py-3 flex items-center justify-between gap-3 cursor-pointer transition-all ${
                  isSelected
                    ? 'border-[1.5px] border-[#007AFF] bg-[#007AFF]/12/20'
                    : 'border border-[#E2E8F0] hover:border-slate-300'
                } ${rule.enabled ? '' : '!bg-white/45'}`}
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleRuleSelect(rule.id, e.shiftKey);
                    }}
                    aria-label="选择规则"
                    className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                      isSelected
                        ? 'bg-[#007AFF] border-[#007AFF] text-white'
                        : 'bg-white border-slate-300 hover:border-[#007AFF]'
                    }`}
                  >
                    {isSelected && <Check className="w-3 h-3 stroke-[2.5]" />}
                  </button>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="px-2 py-0.5 rounded bg-[#007AFF]/12 text-[#0062CC] font-mono text-[12px] font-semibold shrink-0">
                        {rule.type}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-[#ECFDF5] text-[#059669] text-[12px] font-medium truncate max-w-[260px]">
                        → {rule.target}
                      </span>
                      {diag?.targetDisabled && (
                        <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] text-[12px] font-semibold shrink-0">
                          目标已停用
                        </span>
                      )}
                      {diag?.targetMissing && (
                        <span className="px-2 py-0.5 rounded bg-[#FEE2E2] text-[#DC2626] text-[12px] font-semibold shrink-0">
                          目标缺失
                        </span>
                      )}
                      {diag?.truncated && (
                        <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] text-[12px] font-semibold shrink-0">
                          已截断
                        </span>
                      )}
                    </div>

                    {rule.payload.trim() !== '' && (
                      <div className="font-mono text-[12px] text-[#334B68] truncate">
                        {rule.payload}
                        {rule.noResolve ? '  [no-resolve]' : ''}
                      </div>
                    )}
                  </div>
                </div>

                {/* Right Controls */}
                <div
                  className="flex items-center gap-0.5 shrink-0"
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
                        onClick={() => void handleMoveRule(rule.id, 'top')}
                        title="置顶"
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                      >
                        <ArrowUpToLine className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => void handleMoveRule(rule.id, 'up')}
                        title="上移"
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                      >
                        <ArrowUp className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === rules.length - 1}
                        onClick={() => void handleMoveRule(rule.id, 'down')}
                        title="下移"
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                      >
                        <ArrowDown className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === rules.length - 1}
                        onClick={() => void handleMoveRule(rule.id, 'bottom')}
                        title="置底"
                        className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                      >
                        <ArrowDownToLine className="w-3.5 h-3.5" />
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
            );
          })}

          {filteredRules.length > visibleLimit && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setVisibleLimit((v) => v + PAGE_STEP)}
                className="flex-1 py-2.5 rounded-xl bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[13px] font-medium text-[#0062CC] transition-colors"
              >
                加载更多（已显示 {visibleLimit} / {filteredRules.length}）
              </button>
              {filteredRules.length - visibleLimit > PAGE_STEP && (
                <button
                  type="button"
                  onClick={() => setVisibleLimit(filteredRules.length)}
                  className="px-4 py-2.5 rounded-xl bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[13px] font-medium text-[#334B68] hover:text-[#0B192E] transition-colors"
                >
                  显示全部
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Floating Bottom Batch Action Bar */}
      {selectedRuleIds.size > 0 && (
        <div className="sticky bottom-3 z-20 bg-white border-[1.5px] border-[#007AFF] shadow-lg rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <span className="text-[13px] font-semibold text-[#0B192E] tabular-nums">
              已选 {selectedRuleIds.size} 条
            </span>
            <button
              type="button"
              onClick={() => setSelectedRuleIds(new Set())}
              className="text-[12px] text-[#334B68] hover:text-[#0B192E]"
            >
              清空
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleBatchToggle(true)}
              className="h-8 px-3 rounded-lg bg-[#ECFDF5] hover:bg-emerald-100 text-[#059669] text-[12px] font-medium transition-colors"
            >
              启用
            </button>
            <button
              type="button"
              onClick={() => void handleBatchToggle(false)}
              className="h-8 px-3 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#0B192E] text-[12px] font-medium transition-colors"
            >
              停用
            </button>
            <button
              type="button"
              onClick={() => setShowRetargetModal(true)}
              className="h-8 px-3 rounded-lg bg-[#007AFF]/12 hover:bg-sky-200/70 text-[#0062CC] text-[12px] font-medium transition-colors"
            >
              改策略
            </button>
            <button
              type="button"
              onClick={() => void handleBatchDelete()}
              className="h-8 px-3 rounded-lg bg-[#FEE2E2] hover:bg-rose-200 text-[#DC2626] text-[12px] font-medium transition-colors"
            >
              删除
            </button>
          </div>
        </div>
      )}

      {/* Mixin Modal */}
      {showMixinModal && donorProfiles.length > 0 && (
        <MixinModal
          mode="rules"
          donorProfiles={donorProfiles}
          onClose={() => setShowMixinModal(false)}
          onConfirm={async (donorId, _groupNames, ruleIds) =>
            onMixinRules(donorId, ruleIds)
          }
        />
      )}

      {/* Batch Retarget Modal */}
      {showRetargetModal && (
        <RetargetRulesModal
          count={selectedRuleIds.size}
          availableTargets={availableTargets}
          onClose={() => setShowRetargetModal(false)}
          onConfirm={async (newTarget) => {
            const ok = await handleBatchRetarget(newTarget);
            if (ok) setShowRetargetModal(false);
            return ok;
          }}
        />
      )}

      {/* Rule Edit Modal */}
      {editingRule && (
        <RuleEditModal
          initial={editingRule}
          isNew={isAddingNew}
          availableTargets={availableTargets}
          ruleProviderNames={ruleProviderNames}
          onClose={() => setEditingRule(null)}
          onSave={async (saved) => {
            const ok = await handleSaveRule(saved, isAddingNew);
            if (ok) setEditingRule(null);
            return ok;
          }}
        />
      )}
    </div>
  );
}

function RetargetRulesModal({
  count,
  availableTargets,
  onClose,
  onConfirm,
}: {
  count: number;
  availableTargets: string[];
  onClose: () => void;
  onConfirm: (newTarget: string) => Promise<boolean>;
}) {
  const [target, setTarget] = useState(availableTargets[0] ?? 'DIRECT');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saving, onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">
            批量修改目标策略（{count} 条）
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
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
                      : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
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
            className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
          />
        </div>

        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!target.trim() || saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onConfirm(target.trim());
              } finally {
                setSaving(false);
              }
            }}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45 transition-colors"
          >
            {saving ? '保存中...' : '确认修改'}
          </button>
        </div>
      </div>
    </div>
  );
}

function RuleEditModal({
  initial,
  isNew,
  availableTargets,
  ruleProviderNames,
  onClose,
  onSave,
}: {
  initial: RuleEntry;
  isNew: boolean;
  availableTargets: string[];
  ruleProviderNames: string[];
  onClose: () => void;
  onSave: (saved: RuleEntry) => Promise<boolean>;
}) {
  const [type, setType] = useState(initial.type || 'DOMAIN-SUFFIX');
  const [payload, setPayload] = useState(initial.payload);
  const [target, setTarget] = useState(initial.target || 'DIRECT');
  const [noResolve, setNoResolve] = useState(initial.noResolve);
  const [saving, setSaving] = useState(false);

  const upperType = type.toUpperCase();
  const isMatch = upperType === 'MATCH';
  const isRuleSet = upperType === 'RULE-SET';
  const ruleProviderSet = useMemo(
    () => new Set(ruleProviderNames),
    [ruleProviderNames],
  );
  const unknownProvider =
    isRuleSet &&
    payload.trim().length > 0 &&
    !ruleProviderSet.has(payload.trim());

  const canSave =
    target.trim().length > 0 && (isMatch || payload.trim().length > 0);

  const triggerSave = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    try {
      await onSave({
        ...initial,
        type: type.trim(),
        payload: isMatch ? '' : payload.trim(),
        target: target.trim(),
        noResolve: isMatch ? false : noResolve,
      });
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.preventDefault();
        onClose();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void triggerSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-2xl shadow-xl flex flex-col max-h-[86vh] overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">
            {isNew ? '添加规则' : '编辑规则'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {/* Rule Type Pills */}
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#334B68]">
              规则类型
            </div>
            <div className="flex flex-wrap gap-1.5">
              {COMMON_RULE_TYPES.map((ruleType) => {
                const sel = upperType === ruleType;
                return (
                  <button
                    key={ruleType}
                    type="button"
                    onClick={() => setType(ruleType)}
                    className={`px-2.5 py-1 rounded-lg font-mono text-[12px] font-semibold border transition-colors ${
                      sel
                        ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                        : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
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
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[12px] font-medium text-[#334B68]">
                  匹配内容
                </label>
                {unknownProvider && (
                  <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] text-[12px] font-semibold">
                    未定义
                  </span>
                )}
              </div>

              {isRuleSet && ruleProviderNames.length > 0 && (
                <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                  {ruleProviderNames.map((prov) => {
                    const sel = payload.trim() === prov;
                    return (
                      <button
                        key={prov}
                        type="button"
                        onClick={() => setPayload(prov)}
                        className={`px-2.5 py-1 rounded-lg font-mono text-[12px] font-medium border transition-colors ${
                          sel
                            ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                            : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
                        }`}
                      >
                        {prov}
                      </button>
                    );
                  })}
                </div>
              )}

              <input
                type="text"
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
                placeholder={
                  isRuleSet
                    ? 'rule-provider 名称'
                    : 'openai.com / 192.168.0.0/16 / CN'
                }
                className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[13px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
              />
            </div>
          )}

          {/* Target Chips + Input */}
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#334B68]">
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
                        : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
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
              className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
            />
          </div>

          {/* no-resolve Switch */}
          {!isMatch && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-between">
              <span className="text-[13px] font-medium text-[#0B192E]">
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
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canSave || saving}
            onClick={() => void triggerSave()}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45 transition-colors"
          >
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}
