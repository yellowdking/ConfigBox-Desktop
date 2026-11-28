import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  Plus,
  GitMerge,
  Search,
  ChevronUp,
  ChevronDown,
  Trash2,
  X,
  Lock,
} from 'lucide-react';
import type { RulesTableViewProps, RuleEntry } from '../../types';

const RULE_TYPES = [
  'DOMAIN-SUFFIX',
  'DOMAIN',
  'DOMAIN-KEYWORD',
  'IP-CIDR',
  'GEOIP',
  'GEOSITE',
  'PROCESS-NAME',
  'RULE-SET',
  'MATCH',
] as const;

const BUILTIN_TARGETS = ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS'];
const ROW_HEIGHT = 32;
const OVERSCAN = 18;

function makeRuleId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  }
  return Math.random().toString(36).slice(2, 10);
}

function getPayloadPlaceholder(ruleType: string): string {
  switch (ruleType.toUpperCase()) {
    case 'DOMAIN-SUFFIX':
      return 'google.com';
    case 'DOMAIN':
      return 'api.openai.com';
    case 'DOMAIN-KEYWORD':
      return 'openai';
    case 'IP-CIDR':
      return '1.1.1.0/24';
    case 'GEOIP':
      return 'CN';
    case 'GEOSITE':
      return 'geolocation-!cn';
    case 'PROCESS-NAME':
      return 'chrome.exe';
    case 'RULE-SET':
      return 'openai';
    case 'MATCH':
      return '兜底规则无需内容';
    default:
      return '匹配内容...';
  }
}

export function RulesTableView({
  snapshot,
  onSaveProfile,
  onMixinRules,
}: RulesTableViewProps) {
  const profile = snapshot.activeProfile;

  // Pinned quick-add bar state
  const [quickType, setQuickType] = useState<string>('DOMAIN-SUFFIX');
  const [quickPayload, setQuickPayload] = useState<string>('');
  const [quickTarget, setQuickTarget] = useState<string>('DIRECT');
  const [quickNoResolve, setQuickNoResolve] = useState<boolean>(false);
  const payloadInputRef = useRef<HTMLInputElement | null>(null);

  // Filter & multi-select state
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastClickedIdxRef = useRef<number | null>(null);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editType, setEditType] = useState<string>('DOMAIN-SUFFIX');
  const [editPayload, setEditPayload] = useState<string>('');

  // Donor batch rule mixin state
  const [mixinOpen, setMixinOpen] = useState(false);
  const [donorId, setDonorId] = useState<string>('');
  const [selectedDonorRuleIds, setSelectedDonorRuleIds] = useState<Set<string>>(new Set());
  const [donorSearch, setDonorSearch] = useState('');
  const [mixinBusy, setMixinBusy] = useState(false);

  // Virtualized viewport state
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewportHeight(el.clientHeight || 600);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const targetOptions = useMemo(() => {
    if (!profile) return BUILTIN_TARGETS;
    const groupNames = profile.proxyGroups.map((g) => g.name);
    const seen = new Set(groupNames);
    const builtins = BUILTIN_TARGETS.filter((b) => !seen.has(b));
    return [...groupNames, ...builtins];
  }, [profile]);

  // Keep quickTarget defaulted to first enabled group or DIRECT
  useEffect(() => {
    if (!profile) return;
    if (!targetOptions.includes(quickTarget)) {
      const firstEnabled = profile.proxyGroups.find((g) => g.enabled)?.name ?? 'DIRECT';
      setQuickTarget(firstEnabled);
    }
  }, [profile, targetOptions, quickTarget]);

  const activeProfileId = profile?.meta.id ?? '';
  useEffect(() => {
    setSelectedIds(new Set());
    setEditingId(null);
    lastClickedIdxRef.current = null;
  }, [activeProfileId]);

  const donorProfiles = useMemo(
    () => snapshot.allProfiles.filter((p) => p.meta.id !== profile?.meta.id),
    [snapshot.allProfiles, profile?.meta.id],
  );

  useEffect(() => {
    if (donorProfiles.length > 0 && !donorProfiles.some((d) => d.meta.id === donorId)) {
      setDonorId(donorProfiles[0].meta.id);
      setSelectedDonorRuleIds(new Set());
    }
  }, [donorProfiles, donorId]);

  const activeDonor = useMemo(
    () => donorProfiles.find((d) => d.meta.id === donorId) ?? null,
    [donorProfiles, donorId],
  );

  const donorTargetSummary = useMemo(() => {
    if (!activeDonor) return [];
    const map = new Map<string, string[]>();
    for (const r of activeDonor.rules) {
      if (r.type.toUpperCase() === 'MATCH') continue;
      const list = map.get(r.target) ?? [];
      list.push(r.id);
      map.set(r.target, list);
    }
    return Array.from(map.entries());
  }, [activeDonor]);

  const filteredDonorRules = useMemo(() => {
    if (!activeDonor) return [];
    const q = donorSearch.trim().toLowerCase();
    return activeDonor.rules.filter((r) => {
      if (r.type.toUpperCase() === 'MATCH') return false;
      if (!q) return true;
      return `${r.type} ${r.payload} ${r.target}`.toLowerCase().includes(q);
    });
  }, [activeDonor, donorSearch]);

  // Separate non-MATCH rules and pinned bottom MATCH rules
  const { regularRules, matchRules } = useMemo(() => {
    const reg: RuleEntry[] = [];
    const mat: RuleEntry[] = [];
    if (profile) {
      for (const r of profile.rules) {
        if (r.type.toUpperCase() === 'MATCH') mat.push(r);
        else reg.push(r);
      }
    }
    return { regularRules: reg, matchRules: mat };
  }, [profile]);

  const ruleTypeCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of regularRules) {
      const t = r.type.toUpperCase();
      map.set(t, (map.get(t) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [regularRules]);

  const filteredRegularRules = useMemo(() => {
    const q = search.trim().toLowerCase();
    return regularRules.filter((r) => {
      if (typeFilter !== 'all' && r.type.toUpperCase() !== typeFilter) return false;
      if (!q) return true;
      return `${r.type} ${r.payload} ${r.target}`.toLowerCase().includes(q);
    });
  }, [regularRules, search, typeFilter]);

  const deleteRuleIds = useCallback(
    async (ids: string[]) => {
      if (!profile || ids.length === 0) return;
      const idSet = new Set(ids);
      const nextRules = profile.rules.filter((r) => !idSet.has(r.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      await onSaveProfile({ ...profile, rules: nextRules }, `删除 ${ids.length} 条规则`);
    },
    [profile, onSaveProfile],
  );

  // Keyboard shortcuts: Ctrl+A & Delete
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        if (filteredRegularRules.length > 0) {
          e.preventDefault();
          setSelectedIds(new Set(filteredRegularRules.map((r) => r.id)));
        }
      } else if (e.key === 'Delete' && selectedIds.size > 0) {
        e.preventDefault();
        void deleteRuleIds(Array.from(selectedIds));
      } else if (e.key === 'Escape' && selectedIds.size > 0) {
        setSelectedIds(new Set());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filteredRegularRules, selectedIds, deleteRuleIds]);

  const handleQuickAdd = async () => {
    if (!profile) return;
    const isMatch = quickType.toUpperCase() === 'MATCH';
    const cleanPayload = isMatch ? '' : quickPayload.trim();
    if (!isMatch && !cleanPayload) {
      payloadInputRef.current?.focus();
      return;
    }

    let nextRules: RuleEntry[];
    if (isMatch) {
      const existingMatchIdx = profile.rules.findIndex(
        (r) => r.type.toUpperCase() === 'MATCH',
      );
      if (existingMatchIdx >= 0) {
        nextRules = profile.rules.map((r, i) =>
          i === existingMatchIdx ? { ...r, target: quickTarget, enabled: true } : r,
        );
      } else {
        nextRules = [
          ...profile.rules,
          {
            id: makeRuleId(),
            type: 'MATCH',
            payload: '',
            target: quickTarget,
            noResolve: false,
            enabled: true,
          },
        ];
      }
    } else {
      const newRule: RuleEntry = {
        id: makeRuleId(),
        type: quickType,
        payload: cleanPayload,
        target: quickTarget,
        noResolve: quickNoResolve,
        enabled: true,
      };
      // Strictly insert BEFORE the first MATCH rule!
      const matchIdx = profile.rules.findIndex((r) => r.type.toUpperCase() === 'MATCH');
      if (matchIdx >= 0) {
        nextRules = [
          ...profile.rules.slice(0, matchIdx),
          newRule,
          ...profile.rules.slice(matchIdx),
        ];
      } else {
        nextRules = [...profile.rules, newRule];
      }
    }

    setQuickPayload('');
    await onSaveProfile({ ...profile, rules: nextRules }, `添加规则 ${quickType}`);
    requestAnimationFrame(() => {
      payloadInputRef.current?.focus();
    });
  };

  const handlePatchRule = async (ruleId: string, patch: Partial<RuleEntry>) => {
    if (!profile) return;
    const nextRules = profile.rules.map((r) => (r.id === ruleId ? { ...r, ...patch } : r));
    await onSaveProfile({ ...profile, rules: nextRules }, '编辑规则');
  };

  const handleMoveRegularRule = async (ruleId: string, delta: -1 | 1) => {
    if (!profile) return;
    const idx = regularRules.findIndex((r) => r.id === ruleId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= regularRules.length) return;
    const nextReg = [...regularRules];
    const [moved] = nextReg.splice(idx, 1);
    nextReg.splice(targetIdx, 0, moved);
    // Re-attach MATCH strictly at bottom
    await onSaveProfile(
      { ...profile, rules: [...nextReg, ...matchRules] },
      '调整规则顺序',
    );
  };

  const commitInlineEdit = async (rule: RuleEntry) => {
    setEditingId(null);
    const cleanPayload = editPayload.trim();
    if (!cleanPayload && editType.toUpperCase() !== 'MATCH') return;
    if (editType === rule.type && cleanPayload === rule.payload) return;
    await handlePatchRule(rule.id, { type: editType, payload: cleanPayload });
  };

  const handleSubmitMixin = async () => {
    if (!donorId || selectedDonorRuleIds.size === 0 || mixinBusy) return;
    setMixinBusy(true);
    try {
      await onMixinRules(donorId, Array.from(selectedDonorRuleIds));
      setSelectedDonorRuleIds(new Set());
      setMixinOpen(false);
    } finally {
      setMixinBusy(false);
    }
  };

  if (!profile) {
    return (
      <div className="h-full flex items-center justify-center text-app-muted text-xs select-none">
        未选择配置
      </div>
    );
  }

  const allFilteredSelected =
    filteredRegularRules.length > 0 &&
    filteredRegularRules.every((r) => selectedIds.has(r.id));
  const someFilteredSelected =
    !allFilteredSelected && filteredRegularRules.some((r) => selectedIds.has(r.id));

  // Virtual window calculations
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIdx = Math.min(
    filteredRegularRules.length,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN,
  );
  const visibleRows = filteredRegularRules.slice(startIdx, endIdx);
  const topPad = startIdx * ROW_HEIGHT;
  const bottomPad = Math.max(0, (filteredRegularRules.length - endIdx) * ROW_HEIGHT);

  const isUnfiltered = !search.trim() && typeFilter === 'all';

  return (
    <div className="h-full flex flex-col bg-app-panel overflow-hidden select-none">
      {/* Pinned 1-Line Quick-Add Bar */}
      <div className="px-3 py-2 border-b border-app-border bg-app-panel flex flex-wrap items-center gap-1.5 shrink-0">
        <select
          value={quickType}
          onChange={(e) => setQuickType(e.target.value)}
          className="h-7 px-2 rounded bg-app-elevated border border-app-border font-mono text-xs text-app-text focus:outline-none focus:border-app-accent shrink-0"
        >
          {RULE_TYPES.map((rt) => (
            <option key={rt} value={rt}>
              {rt}
            </option>
          ))}
        </select>

        <input
          ref={payloadInputRef}
          type="text"
          disabled={quickType === 'MATCH'}
          value={quickType === 'MATCH' ? '' : quickPayload}
          onChange={(e) => setQuickPayload(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleQuickAdd();
            }
          }}
          placeholder={getPayloadPlaceholder(quickType)}
          className="flex-1 min-w-[180px] h-7 px-2.5 rounded bg-app-elevated border border-app-border font-mono text-xs text-app-text placeholder:text-app-faint focus:outline-none focus:border-app-accent disabled:opacity-50"
        />

        <select
          value={quickTarget}
          onChange={(e) => setQuickTarget(e.target.value)}
          className="h-7 px-2 rounded bg-app-elevated border border-app-border text-xs text-app-text max-w-[160px] focus:outline-none focus:border-app-accent shrink-0"
        >
          {targetOptions.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>

        <button
          type="button"
          disabled={quickType === 'MATCH'}
          onClick={() => setQuickNoResolve((v) => !v)}
          className={`h-7 px-2 rounded border font-mono text-[11px] transition-colors shrink-0 disabled:opacity-40 ${
            quickNoResolve
              ? 'border-app-accent bg-app-accentSoft text-app-accent font-medium'
              : 'border-app-border bg-app-elevated text-app-muted hover:text-app-text'
          }`}
        >
          no-resolve
        </button>

        <button
          type="button"
          onClick={() => void handleQuickAdd()}
          className="h-7 px-3 rounded bg-app-accent hover:opacity-90 text-white text-xs font-medium inline-flex items-center gap-1 shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          添加
        </button>

        <button
          type="button"
          onClick={() => setMixinOpen((v) => !v)}
          className={`h-7 px-2.5 rounded border text-xs inline-flex items-center gap-1 shrink-0 transition-colors ${
            mixinOpen
              ? 'border-app-accent bg-app-accentSoft text-app-accent font-medium'
              : 'border-app-border bg-app-elevated hover:bg-app-hover text-app-text'
          }`}
        >
          <GitMerge className="w-3.5 h-3.5" />
          混入
        </button>
      </div>

      {/* Inline Donor Target-Group Batch Rule Mixin Panel */}
      {mixinOpen && (
        <div className="px-3 py-2.5 border-b border-app-border bg-app-elevated flex flex-col gap-2 shrink-0">
          {donorProfiles.length === 0 ? (
            <div className="text-xs text-app-faint">无其他配置可混入</div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={donorId}
                  onChange={(e) => {
                    setDonorId(e.target.value);
                    setSelectedDonorRuleIds(new Set());
                  }}
                  className="h-7 px-2 rounded bg-app-panel border border-app-border text-xs text-app-text focus:outline-none focus:border-app-accent"
                >
                  {donorProfiles.map((d) => (
                    <option key={d.meta.id} value={d.meta.id}>
                      {d.meta.name}
                    </option>
                  ))}
                </select>

                <input
                  type="text"
                  value={donorSearch}
                  onChange={(e) => setDonorSearch(e.target.value)}
                  placeholder="筛选来源规则..."
                  className="w-44 h-7 px-2 rounded bg-app-panel border border-app-border text-xs text-app-text focus:outline-none focus:border-app-accent"
                />

                <div className="ml-auto flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMixinOpen(false)}
                    className="h-7 px-2.5 rounded border border-app-border bg-app-panel text-xs text-app-muted"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={selectedDonorRuleIds.size === 0 || mixinBusy}
                    onClick={() => void handleSubmitMixin()}
                    className="h-7 px-3 rounded bg-app-accent text-white text-xs font-medium disabled:opacity-50 tabular-nums"
                  >
                    混入 ({selectedDonorRuleIds.size})
                  </button>
                </div>
              </div>

              {/* Target-Group Batch Toggle Pills */}
              {donorTargetSummary.length > 0 && (
                <div className="flex flex-wrap items-center gap-1">
                  {donorTargetSummary.map(([targetName, ids]) => {
                    const allIn = ids.every((id) => selectedDonorRuleIds.has(id));
                    return (
                      <button
                        key={targetName}
                        type="button"
                        onClick={() =>
                          setSelectedDonorRuleIds((prev) => {
                            const next = new Set(prev);
                            if (allIn) {
                              ids.forEach((id) => next.delete(id));
                            } else {
                              ids.forEach((id) => next.add(id));
                            }
                            return next;
                          })
                        }
                        className={`h-6 px-2 rounded border text-[11px] tabular-nums transition-colors ${
                          allIn
                            ? 'bg-app-accentSoft border-app-accent text-app-accent font-medium'
                            : 'bg-app-panel border-app-border text-app-muted hover:text-app-text'
                        }`}
                      >
                        {targetName} ({ids.length})
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Compact Preview Slice of Donor Rules */}
              {filteredDonorRules.length > 0 && (
                <div className="max-h-32 overflow-y-auto rounded border border-app-border bg-app-panel divide-y divide-app-border/60">
                  {filteredDonorRules.slice(0, 150).map((dr) => {
                    const checked = selectedDonorRuleIds.has(dr.id);
                    return (
                      <div
                        key={dr.id}
                        onClick={() =>
                          setSelectedDonorRuleIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(dr.id)) next.delete(dr.id);
                            else next.add(dr.id);
                            return next;
                          })
                        }
                        className="h-6 px-2 flex items-center gap-2 text-[11px] font-mono cursor-pointer hover:bg-app-hover"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {}}
                          className="w-3 h-3 rounded accent-blue-600 pointer-events-none"
                        />
                        <span className="text-app-muted w-28 shrink-0 truncate">{dr.type}</span>
                        <span className="flex-1 truncate text-app-text">{dr.payload}</span>
                        <span className="text-app-accent shrink-0">{dr.target}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Search Filter & Batch Toolbar */}
      <div className="px-3 py-1.5 border-b border-app-border bg-app-elevated/60 flex flex-wrap items-center gap-2 shrink-0">
        <div className="relative w-48">
          <Search className="w-3.5 h-3.5 text-app-faint absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setScrollTop(0);
              if (scrollRef.current) scrollRef.current.scrollTop = 0;
            }}
            placeholder="搜索规则..."
            className="w-full h-6 pl-7 pr-6 rounded bg-app-panel border border-app-border text-xs text-app-text focus:outline-none focus:border-app-accent"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-app-faint hover:text-app-text"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => setTypeFilter('all')}
            className={`h-5 px-2 rounded text-[11px] whitespace-nowrap transition-colors ${
              typeFilter === 'all'
                ? 'bg-app-accent text-white font-medium'
                : 'bg-app-panel text-app-muted hover:text-app-text'
            }`}
          >
            全部 {regularRules.length}
          </button>
          {ruleTypeCounts.slice(0, 7).map(([rt, cnt]) => (
            <button
              key={rt}
              type="button"
              onClick={() => setTypeFilter(typeFilter === rt ? 'all' : rt)}
              className={`h-5 px-2 rounded font-mono text-[10px] whitespace-nowrap transition-colors ${
                typeFilter === rt
                  ? 'bg-app-accentSoft text-app-accent border border-app-accent/40 font-medium'
                  : 'bg-app-panel text-app-muted hover:text-app-text'
              }`}
            >
              {rt} {cnt}
            </button>
          ))}
        </div>

        {selectedIds.size > 0 && (
          <div className="ml-auto flex items-center gap-1.5">
            <span className="text-xs text-app-accent font-medium tabular-nums">
              已选 {selectedIds.size}
            </span>
            <button
              type="button"
              onClick={() => void deleteRuleIds(Array.from(selectedIds))}
              className="h-6 px-2 rounded bg-rose-500/10 border border-rose-500/30 text-rose-500 hover:bg-rose-500/20 text-xs inline-flex items-center gap-1 tabular-nums"
            >
              <Trash2 className="w-3 h-3" />
              删除 ({selectedIds.size})
            </button>
          </div>
        )}
      </div>

      {/* Column Header */}
      <div className="h-7 px-2 border-b border-app-border bg-app-elevated flex items-center text-[11px] font-medium text-app-muted shrink-0">
        <div className="w-7 flex items-center justify-center shrink-0">
          <input
            type="checkbox"
            checked={allFilteredSelected}
            ref={(el) => {
              if (el) el.indeterminate = someFilteredSelected;
            }}
            onChange={() => {
              if (allFilteredSelected) {
                setSelectedIds((prev) => {
                  const next = new Set(prev);
                  filteredRegularRules.forEach((r) => next.delete(r.id));
                  return next;
                });
              } else {
                setSelectedIds((prev) => {
                  const next = new Set(prev);
                  filteredRegularRules.forEach((r) => next.add(r.id));
                  return next;
                });
              }
            }}
            className="w-3.5 h-3.5 rounded accent-blue-600 cursor-pointer"
          />
        </div>
        <div className="w-12 shrink-0 text-right pr-2">#</div>
        <div className="w-11 shrink-0">启用</div>
        <div className="w-32 shrink-0 pr-2">类型</div>
        <div className="flex-1 min-w-[160px] pr-2">内容</div>
        <div className="w-40 shrink-0 pr-2">目标</div>
        <div className="w-20 shrink-0">附加</div>
        <div className="w-20 shrink-0 text-right pr-1">操作</div>
      </div>

      {/* Virtualized / Windowed 32px Rule Rows */}
      <div
        ref={scrollRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="flex-1 overflow-y-auto"
      >
        {filteredRegularRules.length === 0 ? (
          <div className="h-32 flex items-center justify-center text-xs text-app-faint">
            无匹配规则
          </div>
        ) : (
          <div>
            {topPad > 0 && <div style={{ height: topPad }} />}
            <div className="divide-y divide-app-border/60">
              {visibleRows.map((rule, localIdx) => {
                const idx = startIdx + localIdx;
                const isSelected = selectedIds.has(rule.id);
                const isEditing = editingId === rule.id;

                return (
                  <div
                    key={rule.id}
                    className={`group h-8 px-2 flex items-center text-xs transition-colors ${
                      isSelected ? 'bg-app-active' : 'hover:bg-app-hover/70'
                    } ${!rule.enabled ? 'opacity-50' : ''}`}
                  >
                    {/* Checkbox */}
                    <div
                      className="w-7 flex items-center justify-center shrink-0 cursor-pointer"
                      onClick={(e) => {
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          if (e.shiftKey && lastClickedIdxRef.current !== null) {
                            const s = Math.min(lastClickedIdxRef.current, idx);
                            const end = Math.max(lastClickedIdxRef.current, idx);
                            const shouldSelect = !prev.has(rule.id);
                            for (let i = s; i <= end; i += 1) {
                              const item = filteredRegularRules[i];
                              if (item) {
                                if (shouldSelect) next.add(item.id);
                                else next.delete(item.id);
                              }
                            }
                          } else if (next.has(rule.id)) {
                            next.delete(rule.id);
                          } else {
                            next.add(rule.id);
                          }
                          lastClickedIdxRef.current = idx;
                          return next;
                        });
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {}}
                        className="w-3.5 h-3.5 rounded accent-blue-600 pointer-events-none"
                      />
                    </div>

                    {/* Row # */}
                    <div className="w-12 shrink-0 text-right pr-2 font-mono text-[11px] text-app-faint tabular-nums">
                      {idx + 1}
                    </div>

                    {/* Enable Switch */}
                    <div className="w-11 shrink-0 flex items-center">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={rule.enabled}
                        onClick={() =>
                          void handlePatchRule(rule.id, { enabled: !rule.enabled })
                        }
                        className={`w-7 h-4 rounded-full p-0.5 transition-colors ${
                          rule.enabled ? 'bg-app-accent' : 'bg-app-borderStrong'
                        }`}
                      >
                        <div
                          className={`w-3 h-3 rounded-full bg-white transition-transform ${
                            rule.enabled ? 'translate-x-3' : 'translate-x-0'
                          }`}
                        />
                      </button>
                    </div>

                    {/* Type + Payload (Inline Edit on Click/DoubleClick) */}
                    {isEditing ? (
                      <>
                        <div className="w-32 shrink-0 pr-2">
                          <select
                            value={editType}
                            onChange={(e) => setEditType(e.target.value)}
                            className="w-full h-6 px-1 rounded bg-app-panel border border-app-accent font-mono text-[11px] text-app-text focus:outline-none"
                          >
                            {RULE_TYPES.filter((t) => t !== 'MATCH').map((rt) => (
                              <option key={rt} value={rt}>
                                {rt}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="flex-1 min-w-[160px] pr-2">
                          <input
                            type="text"
                            autoFocus
                            value={editPayload}
                            onChange={(e) => setEditPayload(e.target.value)}
                            onBlur={() => void commitInlineEdit(rule)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void commitInlineEdit(rule);
                              } else if (e.key === 'Escape') {
                                setEditingId(null);
                              }
                            }}
                            className="w-full h-6 px-1.5 rounded bg-app-panel border border-app-accent font-mono text-xs text-app-text focus:outline-none"
                          />
                        </div>
                      </>
                    ) : (
                      <>
                        <div
                          onDoubleClick={() => {
                            setEditingId(rule.id);
                            setEditType(rule.type);
                            setEditPayload(rule.payload);
                          }}
                          className="w-32 shrink-0 pr-2"
                        >
                          <span className="inline-block px-1.5 py-0.5 rounded bg-app-elevated border border-app-border font-mono text-[10px] text-app-muted">
                            {rule.type}
                          </span>
                        </div>
                        <div
                          onDoubleClick={() => {
                            setEditingId(rule.id);
                            setEditType(rule.type);
                            setEditPayload(rule.payload);
                          }}
                          className="flex-1 min-w-[160px] pr-2 font-mono text-xs text-app-text truncate cursor-text"
                          title={rule.payload}
                        >
                          {rule.payload}
                        </div>
                      </>
                    )}

                    {/* Inline Target Select */}
                    <div className="w-40 shrink-0 pr-2">
                      <select
                        value={rule.target}
                        onChange={(e) =>
                          void handlePatchRule(rule.id, { target: e.target.value })
                        }
                        className="w-full h-6 px-1.5 rounded bg-transparent hover:bg-app-elevated border border-transparent hover:border-app-border text-xs text-app-accent font-medium focus:outline-none focus:border-app-accent"
                      >
                        {!targetOptions.includes(rule.target) && (
                          <option value={rule.target}>{rule.target}</option>
                        )}
                        {targetOptions.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* no-resolve toggle pill */}
                    <div className="w-20 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          void handlePatchRule(rule.id, { noResolve: !rule.noResolve })
                        }
                        className={`px-1.5 py-0.5 rounded font-mono text-[10px] transition-opacity ${
                          rule.noResolve
                            ? 'bg-amber-500/10 border border-amber-500/30 text-amber-600 dark:text-amber-400 opacity-100'
                            : 'text-app-faint opacity-0 group-hover:opacity-70 hover:opacity-100'
                        }`}
                      >
                        no-resolve
                      </button>
                    </div>

                    {/* Move Up / Down + Delete */}
                    <div className="w-20 shrink-0 flex items-center justify-end gap-0.5 pr-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      {isUnfiltered && (
                        <>
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => void handleMoveRegularRule(rule.id, -1)}
                            className="p-0.5 rounded hover:bg-app-elevated text-app-muted hover:text-app-text disabled:opacity-25"
                          >
                            <ChevronUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === regularRules.length - 1}
                            onClick={() => void handleMoveRegularRule(rule.id, 1)}
                            className="p-0.5 rounded hover:bg-app-elevated text-app-muted hover:text-app-text disabled:opacity-25"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => void deleteRuleIds([rule.id])}
                        className="p-0.5 rounded hover:bg-rose-500/10 text-app-muted hover:text-rose-500"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            {bottomPad > 0 && <div style={{ height: bottomPad }} />}
          </div>
        )}
      </div>

      {/* Visually Pinned Bottom MATCH Row */}
      {matchRules.map((mRule) => (
        <div
          key={mRule.id}
          className="h-9 px-2 border-t border-app-borderStrong bg-app-elevated flex items-center text-xs shrink-0"
        >
          <div className="w-7 flex items-center justify-center shrink-0 text-app-faint">
            <Lock className="w-3.5 h-3.5" />
          </div>
          <div className="w-12 shrink-0 text-right pr-2 font-mono text-[10px] text-app-muted">
            兜底
          </div>
          <div className="w-11 shrink-0 flex items-center">
            <button
              type="button"
              role="switch"
              aria-checked={mRule.enabled}
              onClick={() => void handlePatchRule(mRule.id, { enabled: !mRule.enabled })}
              className={`w-7 h-4 rounded-full p-0.5 transition-colors ${
                mRule.enabled ? 'bg-app-accent' : 'bg-app-borderStrong'
              }`}
            >
              <div
                className={`w-3 h-3 rounded-full bg-white transition-transform ${
                  mRule.enabled ? 'translate-x-3' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
          <div className="w-32 shrink-0 pr-2">
            <span className="inline-block px-1.5 py-0.5 rounded bg-app-accentSoft border border-app-accent/30 font-mono text-[10px] font-medium text-app-accent">
              MATCH
            </span>
          </div>
          <div className="flex-1 min-w-[160px] pr-2 text-app-muted font-mono text-[11px]">
            *
          </div>
          <div className="w-40 shrink-0 pr-2">
            <select
              value={mRule.target}
              onChange={(e) => void handlePatchRule(mRule.id, { target: e.target.value })}
              className="w-full h-6 px-1.5 rounded bg-app-panel border border-app-border text-xs text-app-accent font-semibold focus:outline-none focus:border-app-accent"
            >
              {!targetOptions.includes(mRule.target) && (
                <option value={mRule.target}>{mRule.target}</option>
              )}
              {targetOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>
          <div className="w-40 shrink-0" />
        </div>
      ))}
    </div>
  );
}

export default RulesTableView;
