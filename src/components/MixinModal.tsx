import React, { useEffect, useMemo, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import type { RuleEntry, SplitProfile } from '../types';

export interface MixinModalProps {
  open?: boolean;
  mode: 'groups' | 'rules';
  title?: string;
  donorProfiles: SplitProfile[];
  onClose: () => void;
  onConfirm: (
    donorProfileId: string,
    groupNames: string[],
    ruleIds: string[],
    populateNodes: boolean,
  ) => void | boolean | Promise<void | boolean>;
}

function formatClashRule(rule: RuleEntry): string {
  if (rule.type.toUpperCase() === 'MATCH') {
    return `MATCH,${rule.target}`;
  }
  const base = `${rule.type},${rule.payload},${rule.target}`;
  return rule.noResolve ? `${base},no-resolve` : base;
}

export function MixinModal({
  open = true,
  mode,
  title,
  donorProfiles,
  onClose,
  onConfirm,
}: MixinModalProps) {
  const [selectedDonorId, setSelectedDonorId] = useState<string>(
    () => donorProfiles[0]?.meta.id ?? '',
  );
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set());
  const [selectedRuleIds, setSelectedRuleIds] = useState<Set<string>>(new Set());
  const [populateNodes, setPopulateNodes] = useState(true);
  const [ruleSearch, setRuleSearch] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(80);
  const [submitting, setSubmitting] = useState(false);

  const donor = useMemo(
    () =>
      donorProfiles.find((p) => p.meta.id === selectedDonorId) ??
      donorProfiles[0] ??
      null,
    [donorProfiles, selectedDonorId],
  );

  useEffect(() => {
    if (!donor && donorProfiles[0]) {
      setSelectedDonorId(donorProfiles[0].meta.id);
    }
  }, [donor, donorProfiles]);

  useEffect(() => {
    setSelectedGroups(new Set());
    setSelectedRuleIds(new Set());
    setRuleSearch('');
    setVisibleLimit(80);
  }, [donor?.meta.id]);

  useEffect(() => {
    if (!open || !donor) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, donor, submitting, onClose]);

  const rulesByTarget = useMemo(() => {
    if (!donor) return [];
    const map = new Map<string, RuleEntry[]>();
    for (const r of donor.rules) {
      if (r.type.toUpperCase() === 'MATCH') continue;
      const list = map.get(r.target) ?? [];
      list.push(r);
      map.set(r.target, list);
    }
    return Array.from(map.entries());
  }, [donor]);

  const filteredRules = useMemo(() => {
    if (!donor) return [];
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return donor.rules;
    return donor.rules.filter(
      (r) =>
        r.payload.toLowerCase().includes(q) ||
        r.target.toLowerCase().includes(q) ||
        r.type.toLowerCase().includes(q),
    );
  }, [donor, ruleSearch]);

  if (!open || !donor) return null;

  const modalTitle =
    title ?? (mode === 'groups' ? '从配置池混入策略组' : '从配置池混入规则');

  const canConfirm =
    mode === 'groups' ? selectedGroups.size > 0 : selectedRuleIds.size > 0;

  const toggleGroup = (name: string) => {
    setSelectedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const toggleRule = (id: string) => {
    setSelectedRuleIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleTargetBatch = (rules: RuleEntry[]) => {
    const ids = rules.map((r) => r.id);
    setSelectedRuleIds((prev) => {
      const allChecked = ids.length > 0 && ids.every((id) => prev.has(id));
      const next = new Set(prev);
      if (allChecked) {
        ids.forEach((id) => next.delete(id));
      } else {
        ids.forEach((id) => next.add(id));
      }
      return next;
    });
  };

  const handleConfirm = async () => {
    if (!canConfirm || submitting) return;
    setSubmitting(true);
    try {
      const ok = await onConfirm(
        donor.meta.id,
        Array.from(selectedGroups),
        Array.from(selectedRuleIds),
        populateNodes,
      );
      if (ok !== false) {
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl bg-white border border-[#E2E8F0] rounded-2xl shadow-xl flex flex-col max-h-[84vh] overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between shrink-0">
          <h3 className="text-[16px] font-semibold text-[#0F172A]">{modalTitle}</h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#64748B] hover:text-[#0F172A] hover:bg-[#F8FAFC] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {/* Step 1: Donor selector */}
          <div className="space-y-2">
            <div className="text-[12px] font-medium text-[#64748B]">
              1. 选择来源配置
            </div>
            <div className="flex flex-wrap gap-1.5">
              {donorProfiles.map((prof) => {
                const active = prof.meta.id === donor.meta.id;
                return (
                  <button
                    key={prof.meta.id}
                    type="button"
                    onClick={() => setSelectedDonorId(prof.meta.id)}
                    className={`px-3 py-1.5 rounded-lg text-[12px] font-medium border transition-colors ${
                      active
                        ? 'bg-[#E0F2FE] text-[#0284C7] border-[#0284C7]'
                        : 'bg-[#F8FAFC] text-[#0F172A] border-[#E2E8F0] hover:border-slate-300'
                    }`}
                  >
                    {prof.meta.name}
                  </button>
                );
              })}
            </div>
          </div>

          {mode === 'groups' ? (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-[#64748B]">
                    2. 勾选策略组 ({selectedGroups.size}/{donor.proxyGroups.length})
                  </span>
                  {donor.proxyGroups.length > 0 && (
                    <div className="flex items-center gap-2 text-[12px]">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedGroups(
                            new Set(donor.proxyGroups.map((g) => g.name)),
                          )
                        }
                        className="text-[#0284C7] hover:underline font-medium"
                      >
                        全选
                      </button>
                      {selectedGroups.size > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedGroups(new Set())}
                          className="text-[#64748B] hover:text-[#DC2626]"
                        >
                          清空
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {donor.proxyGroups.length === 0 ? (
                  <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#64748B] text-center">
                    该配置暂无策略组
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                    {donor.proxyGroups.map((g) => {
                      const sel = selectedGroups.has(g.name);
                      return (
                        <div
                          key={g.id}
                          onClick={() => toggleGroup(g.name)}
                          className={`px-3.5 py-2.5 rounded-xl border cursor-pointer flex items-center justify-between transition-colors ${
                            sel
                              ? 'bg-[#ECFDF5] border-[#059669]'
                              : 'bg-[#F8FAFC] border-[#E2E8F0] hover:border-slate-300'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                                sel
                                  ? 'bg-[#059669] border-[#059669] text-white'
                                  : 'bg-white border-slate-300'
                              }`}
                            >
                              {sel && <Check className="w-3 h-3 stroke-[2.5]" />}
                            </span>
                            <span
                              className={`text-[13px] font-medium truncate ${
                                sel ? 'text-[#059669]' : 'text-[#0F172A]'
                              }`}
                            >
                              {g.name}
                            </span>
                            <span className="text-[11px] text-[#64748B] shrink-0">
                              {g.proxies.length} 项
                            </span>
                          </div>
                          <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] font-mono text-[11px] font-semibold shrink-0">
                            {g.type}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Auto-populate toggle */}
              <div className="px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-between">
                <span className="text-[13px] font-medium text-[#0F172A]">
                  自动填入当前节点
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={populateNodes}
                  onClick={() => setPopulateNodes((v) => !v)}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors ${
                    populateNodes ? 'bg-[#059669]' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                      populateNodes ? 'translate-x-4' : 'translate-x-0.5'
                    }`}
                  />
                </button>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              {/* Target-group 1-click batch chips */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium text-[#64748B]">
                    2. 按目标策略组批量勾选（已选 {selectedRuleIds.size} 条）
                  </span>
                  {donor.rules.length > 0 && (
                    <div className="flex items-center gap-2 text-[12px]">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedRuleIds(
                            new Set(
                              donor.rules
                                .filter((r) => r.type.toUpperCase() !== 'MATCH')
                                .map((r) => r.id),
                            ),
                          )
                        }
                        className="text-[#0284C7] hover:underline font-medium"
                      >
                        全选
                      </button>
                      {selectedRuleIds.size > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedRuleIds(new Set())}
                          className="text-[#64748B] hover:text-[#DC2626]"
                        >
                          清空
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {rulesByTarget.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {rulesByTarget.map(([targetName, list]) => {
                      const allChecked =
                        list.length > 0 &&
                        list.every((r) => selectedRuleIds.has(r.id));
                      return (
                        <button
                          key={targetName}
                          type="button"
                          onClick={() => toggleTargetBatch(list)}
                          className={`px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors ${
                            allChecked
                              ? 'bg-[#ECFDF5] text-[#059669] border-[#059669]'
                              : 'bg-[#F8FAFC] text-[#0F172A] border-[#E2E8F0] hover:border-slate-300'
                          }`}
                        >
                          {targetName} ({list.length})
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Search & rule items */}
              <div className="relative">
                <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={ruleSearch}
                  onChange={(e) => {
                    setRuleSearch(e.target.value);
                    setVisibleLimit(80);
                  }}
                  placeholder="筛选规则..."
                  className="w-full h-9 pl-9 pr-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0F172A] placeholder:text-[#64748B] focus:outline-none focus:border-[#0284C7] focus:bg-white"
                />
              </div>

              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {filteredRules.slice(0, visibleLimit).map((rule) => {
                  const sel = selectedRuleIds.has(rule.id);
                  return (
                    <div
                      key={rule.id}
                      onClick={() => toggleRule(rule.id)}
                      className={`px-3 py-1.5 rounded-lg border cursor-pointer flex items-center gap-2 transition-colors ${
                        sel
                          ? 'bg-[#ECFDF5] border-[#059669] text-[#059669]'
                          : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0F172A] hover:border-slate-300'
                      }`}
                    >
                      <span
                        className={`w-3.5 h-3.5 rounded flex items-center justify-center border shrink-0 ${
                          sel
                            ? 'bg-[#059669] border-[#059669] text-white'
                            : 'bg-white border-slate-300'
                        }`}
                      >
                        {sel && <Check className="w-2.5 h-2.5 stroke-[2.5]" />}
                      </span>
                      <span className="font-mono text-[11px] truncate">
                        {formatClashRule(rule)}
                      </span>
                    </div>
                  );
                })}
                {filteredRules.length > visibleLimit && (
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((v) => v + 120)}
                    className="w-full py-1.5 text-[12px] text-[#0284C7] hover:underline font-medium"
                  >
                    加载更多（剩余 {filteredRules.length - visibleLimit} 条）
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-end gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#64748B] hover:text-[#0F172A] hover:bg-slate-200/60 transition-colors"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!canConfirm || submitting}
            onClick={handleConfirm}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-45 disabled:pointer-events-none transition-colors"
          >
            {submitting ? '混入中...' : '混入当前配置'}
          </button>
        </div>
      </div>
    </div>
  );
}
