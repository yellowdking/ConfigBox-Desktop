import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpDown, Check, Loader2, Search, X } from 'lucide-react';
import {
  formatClashRule,
  formatSubscriptionUserinfo,
  type DonorSelectionInput,
  type GlobalPoolNode,
  type LatencyState,
  type SpeedtestSort,
  type SplitProfile,
} from '../types';

export interface ComposerModalProps {
  allProfiles: SplitProfile[];
  globalNodePool: GlobalPoolNode[];
  poolLatencies: Record<string, LatencyState>;
  onClose: () => void;
  onCompose: (params: {
    name: string;
    baseProfileId: string;
    includeBaseGroups: boolean;
    includeBaseRules: boolean;
    donors: DonorSelectionInput[];
    selectedPoolKeys: string[];
    autoPopulateGroups: string[];
  }) => Promise<boolean>;
}

function latencyColorClass(ms: number): string {
  if (ms < 150) return 'text-[#059669] bg-[#ECFDF5] border-[#059669]/25';
  if (ms < 400) return 'text-[#D97706] bg-[#FEF3C7] border-[#D97706]/25';
  return 'text-[#DC2626] bg-[#FEE2E2] border-[#DC2626]/25';
}

function speedColorClass(speedMBps: number): string {
  if (speedMBps >= 5) return 'text-[#059669] bg-[#ECFDF5] border-[#059669]/25';
  if (speedMBps >= 1) return 'text-[#0062CC] bg-[#007AFF]/12 border-[#007AFF]/25';
  return 'text-[#D97706] bg-[#FEF3C7] border-[#D97706]/25';
}

function formatSpeedMBps(speedMBps: number): string {
  if (speedMBps >= 1) return `${speedMBps.toFixed(1)} MB/s`;
  return `${Math.max(1, Math.round(speedMBps * 1024))} KB/s`;
}

function shortErrorText(err?: string | null): string {
  if (!err) return '超时';
  if (err.includes('超时') || /timeout|timed out|deadline/i.test(err)) {
    return '超时';
  }
  return '失败';
}

export const ComposerModal: React.FC<ComposerModalProps> = ({
  allProfiles,
  globalNodePool,
  poolLatencies,
  onClose,
  onCompose,
}) => {
  const [stepTab, setStepTab] = useState<0 | 1 | 2>(0);
  const [profileName, setProfileName] = useState('');
  const [baseProfileId, setBaseProfileId] = useState<string>(
    allProfiles[0]?.meta.id ?? '',
  );
  const [includeBaseGroups, setIncludeBaseGroups] = useState(true);
  const [includeBaseRules, setIncludeBaseRules] = useState(true);

  const [donorGroupMap, setDonorGroupMap] = useState<Record<string, Set<string>>>({});
  const [donorRuleMap, setDonorRuleMap] = useState<Record<string, Set<string>>>({});

  const otherDonors = useMemo(
    () => allProfiles.filter((p) => p.meta.id !== baseProfileId),
    [allProfiles, baseProfileId],
  );

  const [activeDonorId, setActiveDonorId] = useState<string>(
    otherDonors[0]?.meta.id ?? '',
  );

  useEffect(() => {
    if (!otherDonors.some((d) => d.meta.id === activeDonorId)) {
      setActiveDonorId(otherDonors[0]?.meta.id ?? '');
    }
  }, [otherDonors, activeDonorId]);

  const activeDonor = useMemo(
    () =>
      otherDonors.find((d) => d.meta.id === activeDonorId) ?? otherDonors[0] ?? null,
    [otherDonors, activeDonorId],
  );

  const [poolSourceFilter, setPoolSourceFilter] = useState('全部来源');
  const [poolSearch, setPoolSearch] = useState('');
  const [poolSort, setPoolSort] = useState<SpeedtestSort>('default');
  const [selectedPoolKeys, setSelectedPoolKeys] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);

  const poolSources = useMemo(() => {
    const names = Array.from(new Set(globalNodePool.map((n) => n.originProfileName)));
    return ['全部来源', ...names];
  }, [globalNodePool]);

  const filteredPoolNodes = useMemo(() => {
    const q = poolSearch.trim().toLowerCase();
    const base = globalNodePool.filter((entry) => {
      const matchSource =
        poolSourceFilter === '全部来源' ||
        entry.originProfileName === poolSourceFilter;
      if (!matchSource) return false;
      if (!q) return true;
      return (
        entry.node.name.toLowerCase().includes(q) ||
        entry.node.server.toLowerCase().includes(q) ||
        entry.originProfileName.toLowerCase().includes(q)
      );
    });
    if (poolSort === 'default') return base;
    return base
      .map((entry, idx) => ({
        entry,
        idx,
        lat: poolLatencies[entry.key] ?? poolLatencies[entry.node.id],
      }))
      .sort((a, b) => {
        if (poolSort === 'latency') {
          const la = a.lat?.latencyMs;
          const lb = b.lat?.latencyMs;
          const va =
            typeof la === 'number' && la >= 0 ? la : Number.MAX_SAFE_INTEGER;
          const vb =
            typeof lb === 'number' && lb >= 0 ? lb : Number.MAX_SAFE_INTEGER;
          return va !== vb ? va - vb : a.idx - b.idx;
        }
        const sa = a.lat?.speedMBps;
        const sb = b.lat?.speedMBps;
        const va = typeof sa === 'number' && sa > 0 ? sa : -1;
        const vb = typeof sb === 'number' && sb > 0 ? sb : -1;
        if (va !== vb) return vb - va;
        const la = a.lat?.latencyMs;
        const lb = b.lat?.latencyMs;
        const da =
          typeof la === 'number' && la >= 0 ? la : Number.MAX_SAFE_INTEGER;
        const db =
          typeof lb === 'number' && lb >= 0 ? lb : Number.MAX_SAFE_INTEGER;
        return da !== db ? da - db : a.idx - b.idx;
      })
      .map((x) => x.entry);
  }, [globalNodePool, poolSourceFilter, poolSearch, poolSort, poolLatencies]);

  const connectedFilteredPool = useMemo(
    () =>
      filteredPoolNodes.filter((entry) => {
        const lat = poolLatencies[entry.key] ?? poolLatencies[entry.node.id];
        return Boolean(lat && !lat.testing && typeof lat.latencyMs === 'number');
      }),
    [filteredPoolNodes, poolLatencies],
  );

  const baseProfile = useMemo(
    () => allProfiles.find((p) => p.meta.id === baseProfileId) ?? allProfiles[0],
    [allProfiles, baseProfileId],
  );

  const resultingGroupNames = useMemo(() => {
    if (!baseProfile) return [];
    const list: string[] = [];
    const seen = new Set<string>();
    if (includeBaseGroups) {
      for (const g of baseProfile.proxyGroups) {
        if (!seen.has(g.name)) {
          seen.add(g.name);
          list.push(g.name);
        }
      }
    }
    for (const donor of allProfiles) {
      if (donor.meta.id === baseProfileId) continue;
      const picked = donorGroupMap[donor.meta.id];
      if (!picked) continue;
      for (const g of donor.proxyGroups) {
        if (picked.has(g.name) && !seen.has(g.name)) {
          seen.add(g.name);
          list.push(g.name);
        }
      }
    }
    return list;
  }, [baseProfile, includeBaseGroups, donorGroupMap, allProfiles, baseProfileId]);

  const hasEditedAutoGroupsRef = useRef(false);
  const [autoPopulateGroups, setAutoPopulateGroups] = useState<Set<string>>(
    () => new Set(resultingGroupNames.slice(0, 2)),
  );

  useEffect(() => {
    setAutoPopulateGroups((prev) => {
      const valid = Array.from(prev).filter((g) => resultingGroupNames.includes(g));
      if (hasEditedAutoGroupsRef.current || valid.length > 0) {
        return new Set(valid);
      }
      return new Set(resultingGroupNames.slice(0, 2));
    });
  }, [resultingGroupNames]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, submitting]);

  const rulesByTarget = useMemo(() => {
    if (!activeDonor) return [] as Array<[string, SplitProfile['rules']]>;
    const map = new Map<string, SplitProfile['rules']>();
    for (const r of activeDonor.rules) {
      if (r.type.toUpperCase() === 'MATCH') continue;
      const list = map.get(r.target) ?? [];
      list.push(r);
      map.set(r.target, list);
    }
    return Array.from(map.entries());
  }, [activeDonor]);

  if (!baseProfile) return null;

  const totalExtraGroups = Object.entries(donorGroupMap)
    .filter(([id]) => id !== baseProfileId)
    .reduce((acc, [, s]) => acc + s.size, 0);

  const totalExtraRules = Object.entries(donorRuleMap)
    .filter(([id]) => id !== baseProfileId)
    .reduce((acc, [, s]) => acc + s.size, 0);

  const toggleDonorGroup = (donorId: string, groupName: string) => {
    setDonorGroupMap((prev) => {
      const next = new Set(prev[donorId] ?? []);
      if (next.has(groupName)) next.delete(groupName);
      else next.add(groupName);
      return { ...prev, [donorId]: next };
    });
  };

  const toggleDonorRuleBatch = (donorId: string, ruleIds: string[]) => {
    setDonorRuleMap((prev) => {
      const next = new Set(prev[donorId] ?? []);
      const allSelected = ruleIds.length > 0 && ruleIds.every((id) => next.has(id));
      if (allSelected) {
        for (const id of ruleIds) next.delete(id);
      } else {
        for (const id of ruleIds) next.add(id);
      }
      return { ...prev, [donorId]: next };
    });
  };

  const toggleSingleRule = (donorId: string, ruleId: string) => {
    setDonorRuleMap((prev) => {
      const next = new Set(prev[donorId] ?? []);
      if (next.has(ruleId)) next.delete(ruleId);
      else next.add(ruleId);
      return { ...prev, [donorId]: next };
    });
  };

  const togglePoolKey = (key: string) => {
    setSelectedPoolKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleAutoGroup = (groupName: string) => {
    hasEditedAutoGroupsRef.current = true;
    setAutoPopulateGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupName)) next.delete(groupName);
      else next.add(groupName);
      return next;
    });
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const donors: DonorSelectionInput[] = allProfiles
        .filter((p) => p.meta.id !== baseProfileId)
        .map((p) => ({
          donorProfileId: p.meta.id,
          selectedGroupNames: Array.from(donorGroupMap[p.meta.id] ?? []),
          selectedRuleIds: Array.from(donorRuleMap[p.meta.id] ?? []),
        }))
        .filter(
          (d) => d.selectedGroupNames.length > 0 || d.selectedRuleIds.length > 0,
        );

      const ok = await onCompose({
        name: profileName.trim() || `${baseProfile.meta.name} · 定制`,
        baseProfileId,
        includeBaseGroups,
        includeBaseRules,
        donors,
        selectedPoolKeys: Array.from(selectedPoolKeys),
        autoPopulateGroups: Array.from(autoPopulateGroups),
      });
      if (ok) onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-[#FFFFFF] border border-[#E2E8F0] rounded-2xl shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 pt-4 pb-3 flex items-center justify-between border-b border-[#E2E8F0]">
          <div>
            <h2 className="text-[16px] font-semibold text-[#0B192E]">撮合新建配置</h2>
            <p className="text-[12px] text-[#334B68] font-mono mt-0.5">
              基底 {baseProfile.meta.name} · +{totalExtraGroups} 策略组 · +{totalExtraRules} 规则 · {selectedPoolKeys.size} 节点
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-lg inline-flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 3-Step Tab Bar */}
        <div className="px-5 pt-3 bg-[#FFFFFF]">
          <div className="grid grid-cols-3 gap-1.5 p-1 bg-[#F8FAFC] border border-[#E2E8F0] rounded-xl">
            {(
              [
                [0, '1. 基底'],
                [1, '2. 策略组/规则'],
                [2, '3. 选节点'],
              ] as const
            ).map(([idx, label]) => {
              const active = stepTab === idx;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setStepTab(idx)}
                  className={`h-8 rounded-lg text-[13px] font-medium transition-colors ${
                    active
                      ? 'bg-[#FFFFFF] text-[#0062CC] shadow-sm border border-[#E2E8F0]'
                      : 'text-[#334B68] hover:text-[#0B192E]'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div className="h-[410px] overflow-y-auto px-5 py-4 space-y-4">
          {stepTab === 0 && (
            <>
              <div>
                <label className="block text-[12px] font-medium text-[#334B68] mb-1.5">
                  配置名称
                </label>
                <input
                  type="text"
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  placeholder={`${baseProfile.meta.name} · 定制`}
                  className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[14px] text-[#0B192E] placeholder:text-[#334B68]/70 focus:outline-none focus:border-[#007AFF] focus:bg-[#FFFFFF] transition-colors"
                />
              </div>

              <div>
                <div className="text-[12px] font-medium text-[#334B68] mb-2">
                  基底配置
                </div>
                <div className="space-y-2">
                  {allProfiles.map((prof) => {
                    const selected = prof.meta.id === baseProfileId;
                    const quota = formatSubscriptionUserinfo(
                      prof.meta.subscriptionUserinfo,
                    );
                    return (
                      <button
                        key={prof.meta.id}
                        type="button"
                        onClick={() => setBaseProfileId(prof.meta.id)}
                        className={`w-full text-left px-3.5 py-2.5 rounded-xl border transition-colors flex items-center justify-between gap-3 ${
                          selected
                            ? 'bg-[#007AFF]/12/55 border-[#007AFF]'
                            : 'bg-[#F8FAFC] border-[#E2E8F0] hover:border-slate-300'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div
                            className={`text-[14px] font-medium truncate ${
                              selected ? 'text-[#0062CC]' : 'text-[#0B192E]'
                            }`}
                          >
                            {prof.meta.name}
                          </div>
                          <div className="text-[12px] font-mono text-[#334B68] mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                            <span>
                              {prof.proxyGroups.length} 策略组 · {prof.rules.length} 规则 ·{' '}
                              {prof.proxies.length} 节点
                            </span>
                            {quota && (
                              <span
                                className={
                                  quota.expired ? 'text-[#DC2626]' : 'text-[#334B68]'
                                }
                              >
                                · {quota.text}
                              </span>
                            )}
                          </div>
                        </div>
                        {selected && (
                          <span className="px-2 py-0.5 rounded-md bg-[#007AFF]/12 text-[#0062CC] text-[12px] font-semibold shrink-0">
                            基底
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
                  <span className="text-[13px] text-[#0B192E]">
                    继承基底策略组 ({baseProfile.proxyGroups.length})
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={includeBaseGroups}
                    onClick={() => setIncludeBaseGroups((v) => !v)}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      includeBaseGroups ? 'bg-[#059669]' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        includeBaseGroups ? 'translate-x-4' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]">
                  <span className="text-[13px] text-[#0B192E]">
                    继承基底规则 ({baseProfile.rules.length})
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={includeBaseRules}
                    onClick={() => setIncludeBaseRules((v) => !v)}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                      includeBaseRules ? 'bg-[#059669]' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        includeBaseRules ? 'translate-x-4' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>
              </div>
            </>
          )}

          {stepTab === 1 && (
            <>
              {otherDonors.length === 0 ? (
                <div className="p-6 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-center text-[13px] text-[#334B68]">
                  暂无其他来源配置可混入
                </div>
              ) : (
                <>
                  <div>
                    <div className="text-[12px] font-medium text-[#334B68] mb-2">
                      来源配置
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {otherDonors.map((donor) => {
                        const gCnt = donorGroupMap[donor.meta.id]?.size ?? 0;
                        const rCnt = donorRuleMap[donor.meta.id]?.size ?? 0;
                        const active = activeDonor?.meta.id === donor.meta.id;
                        return (
                          <button
                            key={donor.meta.id}
                            type="button"
                            onClick={() => setActiveDonorId(donor.meta.id)}
                            className={`h-7 px-3 rounded-lg border text-[12px] font-medium transition-colors ${
                              active
                                ? 'bg-[#007AFF]/12 border-[#007AFF] text-[#0062CC]'
                                : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0B192E] hover:border-slate-300'
                            }`}
                          >
                            {donor.meta.name}
                            {gCnt + rCnt > 0 ? ` (+${gCnt}/${rCnt})` : ''}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {activeDonor && (
                    <>
                      <div>
                        <div className="text-[12px] font-medium text-[#334B68] mb-2">
                          挑取策略组 ({donorGroupMap[activeDonor.meta.id]?.size ?? 0}/
                          {activeDonor.proxyGroups.length})
                        </div>
                        {activeDonor.proxyGroups.length === 0 ? (
                          <div className="text-[12px] text-[#334B68]">无策略组</div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {activeDonor.proxyGroups.map((g) => {
                              const sel = Boolean(
                                donorGroupMap[activeDonor.meta.id]?.has(g.name),
                              );
                              return (
                                <button
                                  key={g.id}
                                  type="button"
                                  onClick={() =>
                                    toggleDonorGroup(activeDonor.meta.id, g.name)
                                  }
                                  className={`h-7 px-2.5 rounded-lg border text-[12px] inline-flex items-center gap-1.5 transition-colors ${
                                    sel
                                      ? 'bg-[#ECFDF5] border-[#059669] text-[#059669] font-medium'
                                      : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0B192E] hover:border-slate-300'
                                  }`}
                                >
                                  {sel && <Check className="w-3.5 h-3.5" />}
                                  <span>{g.name}</span>
                                  <span className="font-mono text-[12px] opacity-70">
                                    {g.type}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      <div className="border-t border-[#E2E8F0] pt-3">
                        <div className="text-[12px] font-medium text-[#334B68] mb-2">
                          按目标组勾选规则
                        </div>
                        {rulesByTarget.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 mb-3">
                            {rulesByTarget.map(([targetName, rules]) => {
                              const ids = rules.map((r) => r.id);
                              const pickedSet = donorRuleMap[activeDonor.meta.id];
                              const allChecked =
                                ids.length > 0 &&
                                ids.every((id) => pickedSet?.has(id));
                              return (
                                <button
                                  key={targetName}
                                  type="button"
                                  onClick={() =>
                                    toggleDonorRuleBatch(activeDonor.meta.id, ids)
                                  }
                                  className={`h-7 px-2.5 rounded-lg border text-[12px] inline-flex items-center gap-1 transition-colors ${
                                    allChecked
                                      ? 'bg-[#ECFDF5] border-[#059669] text-[#059669] font-medium'
                                      : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0B192E] hover:border-slate-300'
                                  }`}
                                >
                                  {allChecked && <Check className="w-3.5 h-3.5" />}
                                  <span>
                                    {targetName} ({rules.length})
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}

                        <div className="space-y-1.5">
                          {activeDonor.rules.slice(0, 60).map((rule) => {
                            const sel = Boolean(
                              donorRuleMap[activeDonor.meta.id]?.has(rule.id),
                            );
                            return (
                              <button
                                key={rule.id}
                                type="button"
                                onClick={() =>
                                  toggleSingleRule(activeDonor.meta.id, rule.id)
                                }
                                className={`w-full text-left px-3 py-1.5 rounded-lg border font-mono text-[12px] truncate transition-colors ${
                                  sel
                                    ? 'bg-[#ECFDF5] border-[#059669] text-[#059669]'
                                    : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0B192E] hover:border-slate-300'
                                }`}
                              >
                                {formatClashRule(rule)}
                              </button>
                            );
                          })}
                          {activeDonor.rules.length > 60 && (
                            <div className="text-[12px] text-[#334B68] pt-1">
                              其余 {activeDonor.rules.length - 60} 条可通过上方目标组批量勾选
                            </div>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}
            </>
          )}

          {stepTab === 2 && (
            <>
              <div className="relative">
                <Search className="w-4 h-4 text-[#334B68] absolute left-3 inset-y-0 my-auto pointer-events-none" />
                <input
                  type="text"
                  value={poolSearch}
                  onChange={(e) => setPoolSearch(e.target.value)}
                  placeholder="搜索节点名称 / 地址 / 来源..."
                  className="w-full h-9 pl-9 pr-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68]/70 focus:outline-none focus:border-[#007AFF] focus:bg-[#FFFFFF] transition-colors"
                />
              </div>

              <div className="flex flex-wrap gap-1.5">
                {poolSources.map((src) => {
                  const active = poolSourceFilter === src;
                  return (
                    <button
                      key={src}
                      type="button"
                      onClick={() => setPoolSourceFilter(src)}
                      className={`h-7 px-2.5 rounded-lg border text-[12px] transition-colors ${
                        active
                          ? 'bg-[#007AFF]/12 border-[#007AFF] text-[#0062CC] font-medium'
                          : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#334B68] hover:text-[#0B192E]'
                      }`}
                    >
                      {src}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <span className="text-[#334B68] font-medium tabular-nums">
                  已选 {selectedPoolKeys.size} / 筛选 {filteredPoolNodes.length}
                </span>
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      setPoolSort((prev) =>
                        prev === 'default'
                          ? 'latency'
                          : prev === 'latency'
                            ? 'speed'
                            : 'default',
                      )
                    }
                    className={`inline-flex items-center gap-1 font-medium tabular-nums ${
                      poolSort !== 'default'
                        ? 'text-[#0062CC]'
                        : 'text-[#334B68] hover:text-[#0B192E]'
                    }`}
                  >
                    <ArrowUpDown className="w-3 h-3" />
                    <span>
                      {poolSort === 'latency'
                        ? '按延迟'
                        : poolSort === 'speed'
                          ? '按速率'
                          : '排序'}
                    </span>
                  </button>
                  {connectedFilteredPool.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedPoolKeys((prev) => {
                          const next = new Set(prev);
                          for (const n of connectedFilteredPool) next.add(n.key);
                          return next;
                        })
                      }
                      className="text-[#059669] hover:text-[#047857] font-medium"
                    >
                      全选连通
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedPoolKeys((prev) => {
                        const next = new Set(prev);
                        for (const n of filteredPoolNodes) next.add(n.key);
                        return next;
                      })
                    }
                    className="text-[#0062CC] hover:text-[#0369A1] font-medium"
                  >
                    全选筛选
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedPoolKeys(new Set())}
                    className="text-[#334B68] hover:text-[#0B192E]"
                  >
                    清空
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                {filteredPoolNodes.length === 0 ? (
                  <div className="p-6 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-center text-[13px] text-[#334B68]">
                    暂无匹配节点
                  </div>
                ) : (
                  filteredPoolNodes.map((entry) => {
                    const sel = selectedPoolKeys.has(entry.key);
                    const lat =
                      poolLatencies[entry.key] ?? poolLatencies[entry.node.id];
                    const ms = lat?.latencyMs;
                    const speed = lat?.speedMBps;
                    const egress = lat?.egressIp?.trim();
                    const downMbps =
                      typeof lat?.downMbps === 'number'
                        ? lat.downMbps
                        : typeof speed === 'number'
                          ? speed * 8
                          : null;

                    return (
                      <button
                        key={entry.key}
                        type="button"
                        onClick={() => togglePoolKey(entry.key)}
                        className={`w-full text-left px-3.5 py-2 rounded-xl border transition-colors flex items-center justify-between gap-2 ${
                          sel
                            ? 'bg-[#ECFDF5] border-[#059669]'
                            : 'bg-[#F8FAFC] border-[#E2E8F0] hover:border-slate-300'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`text-[13px] font-medium truncate ${
                                sel ? 'text-[#059669]' : 'text-[#0B192E]'
                              }`}
                            >
                              {entry.node.name}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-[#007AFF]/12 text-[#0062CC] font-mono text-[12px] font-semibold uppercase shrink-0">
                              {entry.node.type}
                            </span>
                          </div>
                          <div className="text-[12px] font-mono text-[#334B68] truncate mt-0.5">
                            来自:{entry.originProfileName} · {entry.node.server}:{entry.node.port}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {egress && (
                            <span
                              role="button"
                              tabIndex={0}
                              onClick={(e) => {
                                e.stopPropagation();
                                navigator.clipboard?.writeText(egress).catch(() => {});
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.stopPropagation();
                                  navigator.clipboard?.writeText(egress).catch(() => {});
                                }
                              }}
                              className="px-2 py-0.5 rounded bg-[#FFFFFF] hover:bg-slate-100 border border-[#E2E8F0] font-mono tabular-nums text-[12px] text-[#334B68] transition-colors"
                            >
                              出口 {egress}
                            </span>
                          )}
                          {lat?.testing && lat.phase === 'speed' ? (
                            <>
                              {typeof ms === 'number' && (
                                <span
                                  className={`px-2 py-0.5 rounded-md border font-mono tabular-nums text-[12px] ${latencyColorClass(
                                    ms,
                                  )}`}
                                >
                                  {ms}ms
                                </span>
                              )}
                              <span className="px-2 py-0.5 rounded-md border border-[#007AFF]/25 bg-[#007AFF]/12 text-[#0062CC] font-mono tabular-nums text-[12px] inline-flex items-center gap-1">
                                <Loader2 className="w-3 h-3 animate-spin" />
                                <span>
                                  {typeof speed === 'number' && speed > 0
                                    ? `↓ ${formatSpeedMBps(speed)}`
                                    : '测带宽'}
                                </span>
                              </span>
                            </>
                          ) : lat?.testing ? (
                            <span className="px-2 py-0.5 rounded-md border border-[#007AFF]/25 bg-[#007AFF]/12 text-[#0062CC] font-mono tabular-nums text-[12px] inline-flex items-center gap-1">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              <span>测速中</span>
                            </span>
                          ) : (
                            <>
                              {typeof speed === 'number' && speed > 0 && (
                                <span
                                  title={
                                    downMbps !== null
                                      ? `${downMbps.toFixed(1)} Mbps`
                                      : undefined
                                  }
                                  className={`px-2 py-0.5 rounded-md border font-mono tabular-nums text-[12px] ${speedColorClass(
                                    speed,
                                  )}`}
                                >
                                  ↓ {formatSpeedMBps(speed)}
                                </span>
                              )}
                              {typeof ms === 'number' ? (
                                <span
                                  className={`px-2 py-0.5 rounded-md border font-mono tabular-nums text-[12px] ${latencyColorClass(
                                    ms,
                                  )}`}
                                >
                                  {ms}ms
                                </span>
                              ) : lat?.error ? (
                                <span
                                  title={lat.error}
                                  className="px-2 py-0.5 rounded-md border border-[#DC2626]/25 bg-[#FEE2E2] text-[#DC2626] font-mono text-[12px]"
                                >
                                  {shortErrorText(lat.error)}
                                </span>
                              ) : null}
                            </>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {resultingGroupNames.length > 0 && (
                <div className="border-t border-[#E2E8F0] pt-3">
                  <div className="text-[12px] font-medium text-[#334B68] mb-2">
                    自动填入策略组
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {resultingGroupNames.map((gName) => {
                      const sel = autoPopulateGroups.has(gName);
                      return (
                        <button
                          key={gName}
                          type="button"
                          onClick={() => toggleAutoGroup(gName)}
                          className={`h-7 px-2.5 rounded-lg border text-[12px] inline-flex items-center gap-1 transition-colors ${
                            sel
                              ? 'bg-[#ECFDF5] border-[#059669] text-[#059669] font-medium'
                              : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0B192E] hover:border-slate-300'
                          }`}
                        >
                          {sel && <Check className="w-3.5 h-3.5" />}
                          <span>{gName}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
          <div className="flex items-center gap-2">
            {stepTab > 0 && (
              <button
                type="button"
                onClick={() => setStepTab((s) => (s === 2 ? 1 : 0))}
                className="h-9 px-3.5 rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] text-[13px] font-medium text-[#0B192E] hover:bg-slate-50 transition-colors"
              >
                上一步
              </button>
            )}
            {stepTab < 2 && (
              <button
                type="button"
                onClick={() => setStepTab((s) => (s === 0 ? 1 : 2))}
                className="h-9 px-3.5 rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] text-[13px] font-medium text-[#0062CC] hover:bg-[#007AFF]/12/40 transition-colors"
              >
                下一步
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E] hover:bg-slate-100 transition-colors"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleSubmit()}
              className="h-9 px-4 rounded-xl bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-50 text-white text-[13px] font-medium transition-colors"
            >
              {submitting ? '生成中...' : '生成配置'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
