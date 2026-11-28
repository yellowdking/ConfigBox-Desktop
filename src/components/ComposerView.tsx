import React, { useEffect, useMemo, useState } from 'react';
import { Check, GitMerge, Link2, Search, Sparkles, X } from 'lucide-react';
import type {
  DonorSelectionInput,
  GlobalPoolNode,
  PoolSnapshot,
  RuleEntry,
  SplitProfile,
} from '../types';

export interface ComposerViewProps {
  snapshot: PoolSnapshot;
  initialBaseProfileId?: string | null;
  onClearInitialBase?: () => void;
  onCompose: (params: {
    name: string;
    baseProfileId: string;
    includeBaseGroups: boolean;
    includeBaseRules: boolean;
    donors: DonorSelectionInput[];
    selectedPoolKeys: string[];
    autoPopulateGroups: string[];
  }) => Promise<void>;
}

interface FlatDonorRule {
  compositeKey: string;
  donorId: string;
  donorName: string;
  rule: RuleEntry;
}

export const ComposerView: React.FC<ComposerViewProps> = ({
  snapshot,
  initialBaseProfileId,
  onClearInitialBase,
  onCompose,
}) => {
  const allProfiles = snapshot.allProfiles;

  const [baseId, setBaseId] = useState<string>(
    () =>
      initialBaseProfileId ||
      snapshot.activeProfile?.meta.id ||
      allProfiles[0]?.meta.id ||
      '',
  );
  const [includeBaseGroups, setIncludeBaseGroups] = useState(true);
  const [includeBaseRules, setIncludeBaseRules] = useState(true);
  const [profileName, setProfileName] = useState('');

  const [donorIds, setDonorIds] = useState<string[]>([]);
  const [selectedGroupsByDonor, setSelectedGroupsByDonor] = useState<
    Record<string, string[]>
  >({});
  const [selectedRulesByDonor, setSelectedRulesByDonor] = useState<
    Record<string, string[]>
  >({});

  const [ruleSearch, setRuleSearch] = useState('');
  const [ruleLimit, setRuleLimit] = useState(300);
  const [lastRuleIdx, setLastRuleIdx] = useState<number | null>(null);

  const [nodeSearch, setNodeSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState<string>('ALL');
  const [protoFilter, setProtoFilter] = useState<string>('ALL');
  const [selectedPoolKeys, setSelectedPoolKeys] = useState<Set<string>>(() => new Set());
  const [lastNodeIdx, setLastNodeIdx] = useState<number | null>(null);

  const [autoPopulateGroups, setAutoPopulateGroups] = useState<Set<string>>(
    () => new Set(),
  );
  const [composing, setComposing] = useState(false);

  useEffect(() => {
    if (initialBaseProfileId) {
      setBaseId(initialBaseProfileId);
      onClearInitialBase?.();
    }
  }, [initialBaseProfileId, onClearInitialBase]);

  useEffect(() => {
    if (!baseId && allProfiles.length > 0) {
      setBaseId(snapshot.activeProfile?.meta.id || allProfiles[0].meta.id);
    }
  }, [allProfiles, baseId, snapshot.activeProfile]);

  const baseProfile: SplitProfile | undefined = useMemo(
    () => allProfiles.find((p) => p.meta.id === baseId),
    [allProfiles, baseId],
  );

  const donorProfiles: SplitProfile[] = useMemo(
    () =>
      donorIds
        .map((id) => allProfiles.find((p) => p.meta.id === id))
        .filter((p): p is SplitProfile => Boolean(p)),
    [allProfiles, donorIds],
  );

  // Set of all selected donor group names (used to highlight matching rules!)
  const highlightedGroupNames = useMemo(() => {
    const s = new Set<string>();
    for (const dId of donorIds) {
      for (const gName of selectedGroupsByDonor[dId] ?? []) {
        s.add(gName);
      }
    }
    return s;
  }, [donorIds, selectedGroupsByDonor]);

  const flatDonorRules: FlatDonorRule[] = useMemo(() => {
    const out: FlatDonorRule[] = [];
    for (const donor of donorProfiles) {
      for (const rule of donor.rules) {
        if (rule.type.toUpperCase() === 'MATCH') continue;
        out.push({
          compositeKey: `${donor.meta.id}::${rule.id}`,
          donorId: donor.meta.id,
          donorName: donor.meta.name,
          rule,
        });
      }
    }
    return out;
  }, [donorProfiles]);

  const filteredDonorRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return flatDonorRules;
    return flatDonorRules.filter(
      (item) =>
        item.rule.payload.toLowerCase().includes(q) ||
        item.rule.target.toLowerCase().includes(q) ||
        item.rule.type.toLowerCase().includes(q) ||
        item.donorName.toLowerCase().includes(q),
    );
  }, [flatDonorRules, ruleSearch]);

  // Unique origin profiles & protocols in global pool
  const poolSources = useMemo(() => {
    const names = new Set<string>();
    for (const entry of snapshot.globalNodePool) {
      if (entry.originProfileName) names.add(entry.originProfileName);
    }
    return Array.from(names);
  }, [snapshot.globalNodePool]);

  const poolProtos = useMemo(() => {
    const types = new Set<string>();
    for (const entry of snapshot.globalNodePool) {
      if (entry.node.type) types.add(entry.node.type.toUpperCase());
    }
    return Array.from(types);
  }, [snapshot.globalNodePool]);

  const filteredPoolNodes: GlobalPoolNode[] = useMemo(() => {
    const rawQ = nodeSearch.trim();
    let regex: RegExp | null = null;
    if (rawQ.startsWith('/') && rawQ.lastIndexOf('/') > 1) {
      const lastSlash = rawQ.lastIndexOf('/');
      try {
        regex = new RegExp(rawQ.slice(1, lastSlash), rawQ.slice(lastSlash + 1) || 'i');
      } catch {
        regex = null;
      }
    }
    const q = rawQ.toLowerCase();

    return snapshot.globalNodePool.filter((entry) => {
      if (sourceFilter !== 'ALL' && entry.originProfileName !== sourceFilter) {
        return false;
      }
      if (protoFilter !== 'ALL' && entry.node.type.toUpperCase() !== protoFilter) {
        return false;
      }
      if (!rawQ) return true;
      if (regex) {
        return regex.test(entry.node.name) || regex.test(entry.node.server);
      }
      return (
        entry.node.name.toLowerCase().includes(q) ||
        entry.node.server.toLowerCase().includes(q) ||
        entry.node.type.toLowerCase().includes(q) ||
        entry.originProfileName.toLowerCase().includes(q)
      );
    });
  }, [snapshot.globalNodePool, nodeSearch, sourceFilter, protoFilter]);

  // Candidate groups for auto-populating selected pool nodes
  const candidateTargetGroups = useMemo(() => {
    const names: string[] = [];
    const seen = new Set<string>();
    if (includeBaseGroups && baseProfile) {
      for (const g of baseProfile.proxyGroups) {
        if (g.enabled && !seen.has(g.name)) {
          seen.add(g.name);
          names.push(g.name);
        }
      }
    }
    for (const dId of donorIds) {
      for (const gName of selectedGroupsByDonor[dId] ?? []) {
        if (!seen.has(gName)) {
          seen.add(gName);
          names.push(gName);
        }
      }
    }
    return names;
  }, [includeBaseGroups, baseProfile, donorIds, selectedGroupsByDonor]);

  const totalSelectedGroups = useMemo(() => {
    let n = includeBaseGroups && baseProfile
      ? baseProfile.proxyGroups.filter((g) => g.enabled).length
      : 0;
    for (const dId of donorIds) {
      n += (selectedGroupsByDonor[dId] ?? []).length;
    }
    return n;
  }, [includeBaseGroups, baseProfile, donorIds, selectedGroupsByDonor]);

  const totalSelectedRules = useMemo(() => {
    let n = includeBaseRules && baseProfile ? baseProfile.rules.length : 0;
    for (const dId of donorIds) {
      n += (selectedRulesByDonor[dId] ?? []).length;
    }
    return n;
  }, [includeBaseRules, baseProfile, donorIds, selectedRulesByDonor]);

  const toggleDonor = (id: string) => {
    setDonorIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const toggleDonorGroup = (donorId: string, groupName: string) => {
    setSelectedGroupsByDonor((prev) => {
      const cur = prev[donorId] ?? [];
      const exists = cur.includes(groupName);
      const next = exists ? cur.filter((x) => x !== groupName) : [...cur, groupName];
      return { ...prev, [donorId]: next };
    });
  };

  const selectMatchingDonorRules = () => {
    if (highlightedGroupNames.size === 0) return;
    setSelectedRulesByDonor((prev) => {
      const next = { ...prev };
      for (const donor of donorProfiles) {
        const cur = new Set(next[donor.meta.id] ?? []);
        for (const r of donor.rules) {
          if (r.type.toUpperCase() !== 'MATCH' && highlightedGroupNames.has(r.target)) {
            cur.add(r.id);
          }
        }
        next[donor.meta.id] = Array.from(cur);
      }
      return next;
    });
  };

  const toggleRule = (item: FlatDonorRule, idx: number, shiftKey: boolean) => {
    setSelectedRulesByDonor((prev) => {
      const next = { ...prev };
      const curSet = new Set(next[item.donorId] ?? []);
      const willSelect = !curSet.has(item.rule.id);

      if (shiftKey && lastRuleIdx !== null) {
        const from = Math.min(lastRuleIdx, idx);
        const to = Math.max(lastRuleIdx, idx);
        for (let k = from; k <= to; k++) {
          const target = filteredDonorRules[k];
          if (!target) continue;
          const s = new Set(next[target.donorId] ?? []);
          if (willSelect) s.add(target.rule.id);
          else s.delete(target.rule.id);
          next[target.donorId] = Array.from(s);
        }
      } else {
        if (willSelect) curSet.add(item.rule.id);
        else curSet.delete(item.rule.id);
        next[item.donorId] = Array.from(curSet);
      }
      return next;
    });
    setLastRuleIdx(idx);
  };

  const togglePoolNode = (key: string, idx: number, shiftKey: boolean) => {
    setSelectedPoolKeys((prev) => {
      const next = new Set(prev);
      const willSelect = !next.has(key);
      if (shiftKey && lastNodeIdx !== null) {
        const from = Math.min(lastNodeIdx, idx);
        const to = Math.max(lastNodeIdx, idx);
        for (let k = from; k <= to; k++) {
          const entry = filteredPoolNodes[k];
          if (!entry) continue;
          if (willSelect) next.add(entry.key);
          else next.delete(entry.key);
        }
      } else {
        if (willSelect) next.add(key);
        else next.delete(key);
      }
      return next;
    });
    setLastNodeIdx(idx);
  };

  const handleCompose = async () => {
    if (!baseId || composing) return;
    setComposing(true);
    try {
      const finalName =
        profileName.trim() || `${baseProfile?.meta.name || '配置'}-撮合`;
      const donors: DonorSelectionInput[] = donorIds.map((dId) => ({
        donorProfileId: dId,
        selectedGroupNames: selectedGroupsByDonor[dId] ?? [],
        selectedRuleIds: selectedRulesByDonor[dId] ?? [],
      }));
      const validPopulate = Array.from(autoPopulateGroups).filter((g) =>
        candidateTargetGroups.includes(g),
      );
      await onCompose({
        name: finalName,
        baseProfileId: baseId,
        includeBaseGroups,
        includeBaseRules,
        donors,
        selectedPoolKeys: Array.from(selectedPoolKeys),
        autoPopulateGroups: validPopulate,
      });
    } finally {
      setComposing(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        handleCompose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (allProfiles.length === 0) {
    return (
      <div className="h-full flex items-center justify-center text-app-muted text-[13px]">
        暂无配置
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-app-bg overflow-hidden">
      {/* Top Action Bar */}
      <div className="h-10 px-3 bg-app-panel border-b border-app-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2">
          <GitMerge className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <span className="font-semibold text-[13px] text-app-text">撮合</span>
          <div className="flex items-center gap-2 ml-2 text-[12px] text-app-muted tabular-nums">
            <span>策略组 {totalSelectedGroups}</span>
            <span>·</span>
            <span>规则 {totalSelectedRules}</span>
            <span>·</span>
            <span>节点 {selectedPoolKeys.size}</span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <input
            type="text"
            value={profileName}
            onChange={(e) => setProfileName(e.target.value)}
            placeholder={`${baseProfile?.meta.name || '配置'}-撮合`}
            className="h-7 w-44 px-2.5 text-[12px] rounded bg-app-elevated border border-app-border focus:border-blue-500 text-app-text outline-none"
          />
          <button
            type="button"
            disabled={!baseId || composing}
            onClick={handleCompose}
            title="Ctrl+Enter"
            className="h-7 px-3 inline-flex items-center gap-1.5 rounded text-[12px] font-medium bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{composing ? '生成中' : '生成配置'}</span>
          </button>
        </div>
      </div>

      {/* 3-Column Studio Body */}
      <div className="flex-1 min-h-0 grid grid-cols-12 gap-2 p-2">
        {/* Column 1: Base + Donors */}
        <div className="col-span-3 min-h-0 flex flex-col gap-2">
          {/* Base Profile */}
          <div className="flex-1 min-h-0 flex flex-col rounded-md bg-app-panel border border-app-border overflow-hidden">
            <div className="h-8 px-2.5 border-b border-app-border flex items-center justify-between shrink-0">
              <span className="text-[12px] font-semibold text-app-text">基底</span>
              <div className="flex items-center gap-2 text-[11px] text-app-muted">
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeBaseGroups}
                    onChange={(e) => setIncludeBaseGroups(e.target.checked)}
                    className="rounded border-app-borderStrong accent-blue-600"
                  />
                  <span>策略组</span>
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeBaseRules}
                    onChange={(e) => setIncludeBaseRules(e.target.checked)}
                    className="rounded border-app-borderStrong accent-blue-600"
                  />
                  <span>规则</span>
                </label>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
              {allProfiles.map((p) => {
                const active = p.meta.id === baseId;
                return (
                  <button
                    key={p.meta.id}
                    type="button"
                    onClick={() => setBaseId(p.meta.id)}
                    className={`w-full h-8 px-2 rounded flex items-center justify-between text-left text-[12px] transition-colors ${
                      active
                        ? 'bg-app-active text-blue-600 dark:text-blue-400 font-medium'
                        : 'text-app-text hover:bg-app-hover'
                    }`}
                  >
                    <span className="truncate">{p.meta.name}</span>
                    <span className="text-[11px] tabular-nums text-app-muted shrink-0 ml-2">
                      {p.proxyGroups.length}组 · {p.rules.length}条
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Donors */}
          <div className="flex-1 min-h-0 flex flex-col rounded-md bg-app-panel border border-app-border overflow-hidden">
            <div className="h-8 px-2.5 border-b border-app-border flex items-center justify-between shrink-0">
              <span className="text-[12px] font-semibold text-app-text">混入源</span>
              <span className="text-[11px] tabular-nums text-app-muted">
                已选 {donorIds.length}
              </span>
            </div>

            <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
              {allProfiles.map((p) => {
                const checked = donorIds.includes(p.meta.id);
                return (
                  <label
                    key={p.meta.id}
                    className={`h-8 px-2 rounded flex items-center justify-between text-[12px] cursor-pointer transition-colors ${
                      checked ? 'bg-app-active text-app-text font-medium' : 'hover:bg-app-hover text-app-text'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleDonor(p.meta.id)}
                        className="rounded border-app-borderStrong accent-blue-600 shrink-0"
                      />
                      <span className="truncate">{p.meta.name}</span>
                    </span>
                    <span className="text-[11px] tabular-nums text-app-muted shrink-0 ml-2">
                      {p.proxyGroups.length}组 · {p.rules.length}条
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        {/* Column 2: Donor Groups + Filterable Rules */}
        <div className="col-span-5 min-h-0 flex flex-col rounded-md bg-app-panel border border-app-border overflow-hidden">
          {/* Donor Groups Chips */}
          <div className="border-b border-app-border flex flex-col max-h-[42%] shrink-0">
            <div className="h-8 px-2.5 border-b border-app-border/60 flex items-center justify-between shrink-0">
              <span className="text-[12px] font-semibold text-app-text">策略组</span>
              {highlightedGroupNames.size > 0 && (
                <button
                  type="button"
                  onClick={selectMatchingDonorRules}
                  className="h-5 px-2 rounded text-[11px] bg-blue-600/10 text-blue-600 dark:text-blue-400 hover:bg-blue-600/20"
                >
                  勾选关联规则
                </button>
              )}
            </div>

            <div className="p-2 overflow-y-auto space-y-2">
              {donorProfiles.length === 0 ? (
                <div className="py-3 text-center text-[12px] text-app-muted">
                  选择混入源后挑选策略组
                </div>
              ) : (
                donorProfiles.map((donor) => {
                  const selectedSet = new Set(selectedGroupsByDonor[donor.meta.id] ?? []);
                  return (
                    <div key={donor.meta.id} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-app-muted">
                        <span className="font-medium truncate">{donor.meta.name}</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedGroupsByDonor((prev) => ({
                                ...prev,
                                [donor.meta.id]: donor.proxyGroups.map((g) => g.name),
                              }))
                            }
                            className="hover:text-app-text"
                          >
                            全选
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedGroupsByDonor((prev) => ({
                                ...prev,
                                [donor.meta.id]: [],
                              }))
                            }
                            className="hover:text-app-text"
                          >
                            清空
                          </button>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {donor.proxyGroups.map((g) => {
                          const selected = selectedSet.has(g.name);
                          return (
                            <button
                              key={g.id}
                              type="button"
                              onClick={() => toggleDonorGroup(donor.meta.id, g.name)}
                              className={`h-6 px-2 rounded-full text-[11px] inline-flex items-center gap-1 border transition-colors ${
                                selected
                                  ? 'bg-blue-600 border-blue-600 text-white'
                                  : 'bg-app-elevated border-app-border text-app-text hover:bg-app-hover'
                              }`}
                            >
                              <span className="truncate max-w-[120px]">{g.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Donor Rules List */}
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="h-8 px-2.5 border-b border-app-border flex items-center justify-between gap-2 shrink-0">
              <span className="text-[12px] font-semibold text-app-text shrink-0">
                规则
              </span>

              <div className="relative flex-1 max-w-[200px] flex items-center">
                <Search className="w-3 h-3 text-app-faint absolute left-2 pointer-events-none" />
                <input
                  type="text"
                  value={ruleSearch}
                  onChange={(e) => {
                    setRuleSearch(e.target.value);
                    setRuleLimit(300);
                  }}
                  placeholder="筛选规则..."
                  className="w-full h-6 pl-6 pr-5 text-[11px] rounded bg-app-elevated border border-app-border focus:border-blue-500 text-app-text outline-none"
                />
                {ruleSearch && (
                  <button
                    type="button"
                    onClick={() => setRuleSearch('')}
                    className="absolute right-1.5 text-app-muted hover:text-app-text"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 text-[11px] text-app-muted shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedRulesByDonor((prev) => {
                      const next = { ...prev };
                      for (const item of filteredDonorRules) {
                        const s = new Set(next[item.donorId] ?? []);
                        s.add(item.rule.id);
                        next[item.donorId] = Array.from(s);
                      }
                      return next;
                    });
                  }}
                  className="hover:text-app-text"
                >
                  全选
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedRulesByDonor({})}
                  className="hover:text-app-text"
                >
                  清空
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-app-border/50">
              {filteredDonorRules.length === 0 ? (
                <div className="h-full flex items-center justify-center text-[12px] text-app-muted">
                  暂无混入规则
                </div>
              ) : (
                <>
                  {filteredDonorRules.slice(0, ruleLimit).map((item, idx) => {
                    const checked = (selectedRulesByDonor[item.donorId] ?? []).includes(
                      item.rule.id,
                    );
                    const isMatchedGroup = highlightedGroupNames.has(item.rule.target);
                    return (
                      <div
                        key={item.compositeKey}
                        onClick={(e) => toggleRule(item, idx, e.shiftKey)}
                        className={`h-7 px-2.5 flex items-center gap-2 text-[12px] cursor-pointer select-none ${
                          isMatchedGroup
                            ? 'bg-amber-500/10 hover:bg-amber-500/15'
                            : checked
                              ? 'bg-app-active/60 hover:bg-app-active'
                              : 'hover:bg-app-hover'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          readOnly
                          className="rounded border-app-borderStrong accent-blue-600 pointer-events-none shrink-0"
                        />
                        <span className="px-1 py-0.5 rounded text-[10px] font-mono bg-app-elevated border border-app-border text-app-muted shrink-0">
                          {item.rule.type}
                        </span>
                        <span className="font-mono text-[11px] truncate flex-1 text-app-text">
                          {item.rule.payload}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[11px] truncate max-w-[96px] shrink-0 ${
                            isMatchedGroup
                              ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300 font-medium'
                              : 'text-app-muted'
                          }`}
                        >
                          {item.rule.target}
                        </span>
                      </div>
                    );
                  })}
                  {filteredDonorRules.length > ruleLimit && (
                    <div className="p-2 text-center">
                      <button
                        type="button"
                        onClick={() => setRuleLimit((n) => n + 500)}
                        className="px-3 py-1 rounded text-[11px] bg-app-elevated border border-app-border text-blue-600 dark:text-blue-400"
                      >
                        加载更多 ({filteredDonorRules.length - ruleLimit})
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Column 3: Global Node Pool + Target Group Chips */}
        <div className="col-span-4 min-h-0 flex flex-col rounded-md bg-app-panel border border-app-border overflow-hidden">
          <div className="p-2 border-b border-app-border space-y-1.5 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-app-text">
                节点池 ({selectedPoolKeys.size}/{snapshot.globalNodePool.length})
              </span>
              <div className="flex items-center gap-1.5 text-[11px] text-app-muted">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedPoolKeys((prev) => {
                      const next = new Set(prev);
                      for (const n of filteredPoolNodes) next.add(n.key);
                      return next;
                    });
                  }}
                  className="hover:text-app-text"
                >
                  全选当前
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedPoolKeys(new Set())}
                  className="hover:text-app-text"
                >
                  清空
                </button>
              </div>
            </div>

            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-app-faint absolute left-2 pointer-events-none" />
              <input
                type="text"
                value={nodeSearch}
                onChange={(e) => setNodeSearch(e.target.value)}
                placeholder="筛选节点..."
                className="w-full h-6 pl-7 pr-6 text-[12px] rounded bg-app-elevated border border-app-border focus:border-blue-500 text-app-text outline-none"
              />
              {nodeSearch && (
                <button
                  type="button"
                  onClick={() => setNodeSearch('')}
                  className="absolute right-1.5 text-app-muted hover:text-app-text"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* Source & Protocol Filter Pills */}
            <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
              <button
                type="button"
                onClick={() => setSourceFilter('ALL')}
                className={`h-5 px-2 rounded-full text-[11px] shrink-0 ${
                  sourceFilter === 'ALL'
                    ? 'bg-blue-600 text-white'
                    : 'bg-app-elevated text-app-muted hover:text-app-text'
                }`}
              >
                全部来源
              </button>
              {poolSources.map((src) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => setSourceFilter(src)}
                  className={`h-5 px-2 rounded-full text-[11px] shrink-0 max-w-[96px] truncate ${
                    sourceFilter === src
                      ? 'bg-blue-600 text-white'
                      : 'bg-app-elevated text-app-muted hover:text-app-text'
                  }`}
                >
                  {src}
                </button>
              ))}
            </div>

            {poolProtos.length > 1 && (
              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => setProtoFilter('ALL')}
                  className={`h-5 px-1.5 rounded text-[10px] font-mono shrink-0 ${
                    protoFilter === 'ALL'
                      ? 'bg-slate-700 text-white dark:bg-slate-200 dark:text-slate-900'
                      : 'bg-app-elevated text-app-muted hover:text-app-text'
                  }`}
                >
                  ALL
                </button>
                {poolProtos.map((pt) => (
                  <button
                    key={pt}
                    type="button"
                    onClick={() => setProtoFilter(pt)}
                    className={`h-5 px-1.5 rounded text-[10px] font-mono shrink-0 ${
                      protoFilter === pt
                        ? 'bg-slate-700 text-white dark:bg-slate-200 dark:text-slate-900'
                        : 'bg-app-elevated text-app-muted hover:text-app-text'
                    }`}
                  >
                    {pt}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Node List */}
          <div className="flex-1 overflow-y-auto divide-y divide-app-border/40">
            {filteredPoolNodes.length === 0 ? (
              <div className="h-full flex items-center justify-center text-[12px] text-app-muted">
                无匹配节点
              </div>
            ) : (
              filteredPoolNodes.map((entry, idx) => {
                const selected = selectedPoolKeys.has(entry.key);
                return (
                  <div
                    key={entry.key}
                    onClick={(e) => togglePoolNode(entry.key, idx, e.shiftKey)}
                    className={`h-7 px-2.5 flex items-center gap-2 text-[12px] cursor-pointer select-none ${
                      selected ? 'bg-app-active' : 'hover:bg-app-hover'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={selected}
                      readOnly
                      className="rounded border-app-borderStrong accent-blue-600 pointer-events-none shrink-0"
                    />
                    <span className="truncate flex-1 text-app-text">
                      {entry.node.name}
                    </span>
                    {entry.node.dialerProxy && (
                      <span
                        title={entry.node.dialerProxy}
                        className="inline-flex items-center gap-0.5 px-1 rounded text-[10px] bg-violet-500/15 text-violet-700 dark:text-violet-300 shrink-0"
                      >
                        <Link2 className="w-2.5 h-2.5" />
                        中转
                      </span>
                    )}
                    <span className="text-[10px] font-mono text-app-muted uppercase shrink-0">
                      {entry.node.type}
                    </span>
                    <span className="text-[10px] text-app-faint truncate max-w-[64px] shrink-0">
                      {entry.originProfileName}
                    </span>
                  </div>
                );
              })
            )}
          </div>

          {/* Bottom Target Groups Auto-Populate */}
          <div className="p-2 border-t border-app-border bg-app-elevated/60 space-y-1.5 shrink-0">
            <div className="flex items-center justify-between text-[11px] text-app-muted">
              <span>填入策略组</span>
              <span>已选 {autoPopulateGroups.size}</span>
            </div>
            <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto">
              {candidateTargetGroups.length === 0 ? (
                <span className="text-[11px] text-app-faint">无可用策略组</span>
              ) : (
                candidateTargetGroups.map((gName) => {
                  const active = autoPopulateGroups.has(gName);
                  return (
                    <button
                      key={gName}
                      type="button"
                      onClick={() =>
                        setAutoPopulateGroups((prev) => {
                          const next = new Set(prev);
                          if (next.has(gName)) next.delete(gName);
                          else next.add(gName);
                          return next;
                        })
                      }
                      className={`h-5 px-2 rounded-full text-[11px] inline-flex items-center gap-1 border transition-colors ${
                        active
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'bg-app-panel border-app-border text-app-text hover:bg-app-hover'
                      }`}
                    >
                      {active && <Check className="w-2.5 h-2.5" />}
                      <span className="truncate max-w-[110px]">{gName}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
