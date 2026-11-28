import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Plus,
  GitMerge,
  ChevronUp,
  ChevronDown,
  ArrowLeft,
  ArrowRight,
  ChevronsLeft,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  GroupsShuttleViewProps,
  SplitProfile,
  ProxyGroupEntry,
} from '../../types';

const QUICK_EMOJIS = ['🚀', '✈️', '⚡', '♻️', '🇭🇰', '🇸🇬', '🇯🇵', '🇺🇸', '🤖', '🎬', '🏠'];
const GROUP_TYPES = ['select', 'url-test', 'fallback', 'load-balance'] as const;
const PROBE_TYPES = new Set(['url-test', 'fallback', 'load-balance']);
const BUILTIN_POLICIES = ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS'];

function makeShortId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  }
  return Math.random().toString(36).slice(2, 10);
}

function formatYamlScalar(val: string): string {
  const trimmed = val.trim();
  if (!trimmed) return '""';
  const first = trimmed[0];
  const needsQuote =
    ['[', '{', '@', '`', '*', '&', '!', '%', '|', '>', '?', '-', ':', '#', ',', '"', "'"].includes(
      first,
    ) ||
    trimmed.includes(': ') ||
    trimmed.includes(' #') ||
    /^(true|false|null|~|\d+(\.\d+)?)$/i.test(trimmed);
  if (needsQuote) {
    const escaped = trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return trimmed;
}

function buildUpdatedGroup(
  base: ProxyGroupEntry,
  patch: Partial<ProxyGroupEntry>,
): ProxyGroupEntry {
  const merged: ProxyGroupEntry = { ...base, ...patch };
  const cleanName = merged.name.trim() || base.name;
  const cleanType = merged.type.trim() || 'select';
  const distinctProxies = Array.from(new Set(merged.proxies));
  const hasDynamic = /\b(use|include-all|include-all-proxies)\s*:/m.test(merged.rawYaml || '');
  const cleanProxies =
    distinctProxies.length === 0 && !hasDynamic ? ['DIRECT'] : distinctProxies;

  const isProbe = PROBE_TYPES.has(cleanType);
  const effectiveUrl = isProbe
    ? merged.url?.trim() || 'https://www.gstatic.com/generate_204'
    : null;
  const effectiveInterval = isProbe
    ? Math.max(60, Number(merged.interval) || 300)
    : null;

  // Preserve extra Mihomo keys (e.g. icon, filter, tolerance, lazy, use) from existing rawYaml
  const extraLines: string[] = [];
  if (merged.rawYaml && merged.rawYaml.trim()) {
    const rawLines = merged.rawYaml.split(/\r?\n/);
    let skippingManagedBlock = false;
    for (const line of rawLines) {
      const isTop =
        line.length > 0 && line[0] !== ' ' && line[0] !== '\t' && !line.startsWith('-');
      if (isTop) {
        skippingManagedBlock = /^(name|type|proxies|url|interval)\s*:/.test(line);
      }
      if (!skippingManagedBlock && line.trim()) {
        extraLines.push(line);
      }
    }
  }

  const outLines: string[] = [
    `name: ${formatYamlScalar(cleanName)}`,
    `type: ${cleanType}`,
  ];
  if (cleanProxies.length > 0) {
    outLines.push('proxies:');
    for (const p of cleanProxies) {
      outLines.push(`  - ${formatYamlScalar(p)}`);
    }
  }
  if (effectiveUrl) {
    outLines.push(`url: ${formatYamlScalar(effectiveUrl)}`);
  }
  if (effectiveInterval !== null) {
    outLines.push(`interval: ${effectiveInterval}`);
  }
  for (const ex of extraLines) {
    outLines.push(ex);
  }

  return {
    ...merged,
    name: cleanName,
    type: cleanType,
    proxies: cleanProxies,
    url: effectiveUrl,
    interval: effectiveInterval,
    rawYaml: outLines.join('\n'),
  };
}

function matchesQueryOrRegex(text: string, query: string): boolean {
  const q = query.trim();
  if (!q) return true;
  if (text.toLowerCase().includes(q.toLowerCase())) return true;
  try {
    const re = new RegExp(q, 'i');
    return re.test(text);
  } catch {
    return false;
  }
}

interface CandidateItem {
  name: string;
  kind: 'policy' | 'group' | 'node';
  relay?: string | null;
  proto?: string;
}

export function GroupsShuttleView({
  snapshot,
  onSaveProfile,
  onMixinGroups,
}: GroupsShuttleViewProps) {
  const profile = snapshot.activeProfile;

  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');

  // Inline donor mixin state
  const [mixinOpen, setMixinOpen] = useState(false);
  const [donorId, setDonorId] = useState<string>('');
  const [donorGroupNames, setDonorGroupNames] = useState<Set<string>>(new Set());
  const [populateNodes, setPopulateNodes] = useState(true);
  const [mixinBusy, setMixinBusy] = useState(false);

  // Left list right-click menu
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; groupId: string } | null>(
    null,
  );

  // Right column drafts
  const [nameDraft, setNameDraft] = useState('');
  const [urlDraft, setUrlDraft] = useState('');
  const [intervalDraft, setIntervalDraft] = useState('300');

  // Shuttle pane filters & selections
  const [memberSearch, setMemberSearch] = useState('');
  const [candidateSearch, setCandidateSearch] = useState('');
  const [candidateTab, setCandidateTab] = useState<'all' | 'node' | 'group' | 'policy'>('all');

  const [checkedMembers, setCheckedMembers] = useState<Set<string>>(new Set());
  const [checkedCandidates, setCheckedCandidates] = useState<Set<string>>(new Set());
  const lastMemberIdxRef = useRef<number | null>(null);
  const lastCandidateIdxRef = useRef<number | null>(null);

  // Keep selectedGroupId pointing to a valid group
  useEffect(() => {
    if (!profile || profile.proxyGroups.length === 0) {
      setSelectedGroupId('');
      return;
    }
    if (!profile.proxyGroups.some((g) => g.id === selectedGroupId)) {
      setSelectedGroupId(profile.proxyGroups[0].id);
    }
  }, [profile, selectedGroupId]);

  const selectedGroup = useMemo(
    () => profile?.proxyGroups.find((g) => g.id === selectedGroupId) ?? null,
    [profile, selectedGroupId],
  );

  // Sync drafts when selected group changes
  useEffect(() => {
    if (!selectedGroup) return;
    setNameDraft(selectedGroup.name);
    setUrlDraft(selectedGroup.url ?? 'https://www.gstatic.com/generate_204');
    setIntervalDraft(String(selectedGroup.interval ?? 300));
    setCheckedMembers(new Set());
    setCheckedCandidates(new Set());
    lastMemberIdxRef.current = null;
    lastCandidateIdxRef.current = null;
  }, [selectedGroup?.id, selectedGroup?.name, selectedGroup?.url, selectedGroup?.interval]);

  useEffect(() => {
    const close = () => setCtxMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, []);

  const donorProfiles = useMemo(
    () => snapshot.allProfiles.filter((p) => p.meta.id !== profile?.meta.id),
    [snapshot.allProfiles, profile?.meta.id],
  );

  useEffect(() => {
    if (donorProfiles.length > 0 && !donorProfiles.some((d) => d.meta.id === donorId)) {
      setDonorId(donorProfiles[0].meta.id);
      setDonorGroupNames(new Set());
    }
  }, [donorProfiles, donorId]);

  const activeDonor = useMemo(
    () => donorProfiles.find((d) => d.meta.id === donorId) ?? null,
    [donorProfiles, donorId],
  );

  const nodeMap = useMemo(() => {
    const map = new Map<string, { relay?: string | null; proto: string }>();
    if (profile) {
      for (const n of profile.proxies) {
        map.set(n.name, { relay: n.dialerProxy, proto: n.type.toUpperCase() });
      }
    }
    return map;
  }, [profile]);

  const groupNameSet = useMemo(
    () => new Set(profile?.proxyGroups.map((g) => g.name) ?? []),
    [profile],
  );

  const memberSet = useMemo(
    () => new Set(selectedGroup?.proxies ?? []),
    [selectedGroup?.proxies],
  );

  const filteredMembers = useMemo(() => {
    if (!selectedGroup) return [];
    return selectedGroup.proxies.filter((m) => matchesQueryOrRegex(m, memberSearch));
  }, [selectedGroup, memberSearch]);

  const candidatePool = useMemo<CandidateItem[]>(() => {
    if (!profile || !selectedGroup) return [];
    const items: CandidateItem[] = [];

    for (const pol of BUILTIN_POLICIES) {
      if (!memberSet.has(pol)) {
        items.push({ name: pol, kind: 'policy' });
      }
    }
    for (const g of profile.proxyGroups) {
      if (g.name !== selectedGroup.name && !memberSet.has(g.name)) {
        items.push({ name: g.name, kind: 'group' });
      }
    }
    for (const n of profile.proxies) {
      if (!memberSet.has(n.name)) {
        items.push({
          name: n.name,
          kind: 'node',
          relay: n.dialerProxy,
          proto: n.type.toUpperCase(),
        });
      }
    }

    return items.filter((item) => {
      if (candidateTab !== 'all' && item.kind !== candidateTab) return false;
      return matchesQueryOrRegex(item.name, candidateSearch);
    });
  }, [profile, selectedGroup, memberSet, candidateTab, candidateSearch]);

  if (!profile) {
    return (
      <div className="h-full flex items-center justify-center text-app-muted text-xs select-none">
        未选择配置
      </div>
    );
  }

  const updateGroupInProfile = async (
    groupId: string,
    patch: Partial<ProxyGroupEntry>,
    desc?: string,
  ) => {
    const target = profile.proxyGroups.find((g) => g.id === groupId);
    if (!target) return;
    const oldName = target.name;
    const updated = buildUpdatedGroup(target, patch);
    const newName = updated.name;

    const updatedGroups = profile.proxyGroups.map((g) => {
      if (g.id === groupId) return updated;
      if (newName !== oldName && g.proxies.includes(oldName)) {
        return buildUpdatedGroup(g, {
          proxies: g.proxies.map((p) => (p === oldName ? newName : p)),
        });
      }
      return g;
    });

    const updatedRules =
      newName === oldName
        ? profile.rules
        : profile.rules.map((r) => (r.target === oldName ? { ...r, target: newName } : r));

    const updatedProxies =
      newName === oldName
        ? profile.proxies
        : profile.proxies.map((n) =>
            n.dialerProxy === oldName ? { ...n, dialerProxy: newName } : n,
          );

    const updatedSubs =
      newName === oldName
        ? profile.nodeSubscriptions
        : profile.nodeSubscriptions.map((s) => ({
            ...s,
            autoAddToGroups: s.autoAddToGroups.map((gn) => (gn === oldName ? newName : gn)),
          }));

    const nextProfile: SplitProfile = {
      ...profile,
      proxyGroups: updatedGroups,
      rules: updatedRules,
      proxies: updatedProxies,
      nodeSubscriptions: updatedSubs,
    };
    await onSaveProfile(nextProfile, desc ?? `编辑策略组 ${newName}`);
  };

  const handleMoveGroupOrder = async (idx: number, delta: -1 | 1) => {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= profile.proxyGroups.length) return;
    const next = [...profile.proxyGroups];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    await onSaveProfile({ ...profile, proxyGroups: next }, '调整策略组顺序');
  };

  const handleCreateGroup = async () => {
    const base = newGroupName.trim() || '新策略组';
    const existing = new Set(profile.proxyGroups.map((g) => g.name));
    let unique = base;
    let i = 2;
    while (existing.has(unique)) {
      unique = `${base} (${i})`;
      i += 1;
    }
    const id = makeShortId();
    const created = buildUpdatedGroup(
      {
        id,
        name: unique,
        type: 'select',
        proxies: ['DIRECT'],
        url: null,
        interval: null,
        rawYaml: '',
        enabled: true,
      },
      {},
    );
    setNewGroupName('');
    setCreatingOpen(false);
    setSelectedGroupId(id);
    await onSaveProfile(
      { ...profile, proxyGroups: [...profile.proxyGroups, created] },
      `新建策略组 ${unique}`,
    );
  };

  const handleDeleteGroup = async (groupId: string) => {
    const target = profile.proxyGroups.find((g) => g.id === groupId);
    if (!target) return;
    const removedName = target.name;
    const remaining = profile.proxyGroups
      .filter((g) => g.id !== groupId)
      .map((g) =>
        g.proxies.includes(removedName)
          ? buildUpdatedGroup(g, {
              proxies: g.proxies.filter((p) => p !== removedName),
            })
          : g,
      );
    setCtxMenu(null);
    await onSaveProfile({ ...profile, proxyGroups: remaining }, `删除策略组 ${removedName}`);
  };

  const handleApplyEmoji = (emoji: string) => {
    if (!selectedGroup) return;
    let stripped = nameDraft.trim();
    for (const em of QUICK_EMOJIS) {
      if (stripped.startsWith(em)) {
        stripped = stripped.slice(em.length).trimStart();
        break;
      }
    }
    const nextName = stripped ? `${emoji} ${stripped}` : emoji;
    setNameDraft(nextName);
    const taken = new Set(
      profile.proxyGroups.filter((g) => g.id !== selectedGroup.id).map((g) => g.name),
    );
    if (!taken.has(nextName)) {
      void updateGroupInProfile(selectedGroup.id, { name: nextName }, `重命名 ${nextName}`);
    }
  };

  const commitNameDraft = () => {
    if (!selectedGroup) return;
    const clean = nameDraft.trim();
    if (!clean || clean === selectedGroup.name) {
      setNameDraft(selectedGroup.name);
      return;
    }
    const taken = new Set(
      profile.proxyGroups.filter((g) => g.id !== selectedGroup.id).map((g) => g.name),
    );
    let finalName = clean;
    let i = 2;
    while (taken.has(finalName)) {
      finalName = `${clean} (${i})`;
      i += 1;
    }
    setNameDraft(finalName);
    void updateGroupInProfile(selectedGroup.id, { name: finalName }, `重命名 ${finalName}`);
  };

  // Shuttle helpers
  const addCandidatesToGroup = (names: string[]) => {
    if (!selectedGroup || names.length === 0) return;
    const existing = new Set(selectedGroup.proxies);
    const toAdd = names.filter((nm) => !existing.has(nm));
    if (toAdd.length === 0) return;
    // Remove placeholder DIRECT if user is adding real nodes to a single-DIRECT group? Keep existing intact so user has explicit control
    const nextProxies = [...selectedGroup.proxies, ...toAdd];
    setCheckedCandidates((prev) => {
      const next = new Set(prev);
      names.forEach((n) => next.delete(n));
      return next;
    });
    void updateGroupInProfile(selectedGroup.id, { proxies: nextProxies }, '添加策略组成员');
  };

  const removeMembersFromGroup = (names: string[]) => {
    if (!selectedGroup || names.length === 0) return;
    const removeSet = new Set(names);
    const nextProxies = selectedGroup.proxies.filter((m) => !removeSet.has(m));
    setCheckedMembers((prev) => {
      const next = new Set(prev);
      names.forEach((n) => next.delete(n));
      return next;
    });
    void updateGroupInProfile(
      selectedGroup.id,
      { proxies: nextProxies.length > 0 ? nextProxies : ['DIRECT'] },
      '移除策略组成员',
    );
  };

  const moveMemberOrder = (memberName: string, delta: -1 | 1) => {
    if (!selectedGroup) return;
    const idx = selectedGroup.proxies.indexOf(memberName);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= selectedGroup.proxies.length) return;
    const next = [...selectedGroup.proxies];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    void updateGroupInProfile(selectedGroup.id, { proxies: next }, '调整成员顺序');
  };

  const handleSubmitMixin = async () => {
    if (!donorId || donorGroupNames.size === 0 || mixinBusy) return;
    setMixinBusy(true);
    try {
      await onMixinGroups(donorId, Array.from(donorGroupNames), populateNodes);
      setDonorGroupNames(new Set());
      setMixinOpen(false);
    } finally {
      setMixinBusy(false);
    }
  };

  return (
    <div className="h-full flex bg-app-panel overflow-hidden select-none relative">
      {/* Left Master Column (260px) */}
      <div className="w-[260px] shrink-0 border-r border-app-border flex flex-col bg-app-panel">
        <div className="h-10 px-2.5 border-b border-app-border flex items-center justify-between gap-1.5 shrink-0">
          <span className="text-xs font-semibold text-app-text tabular-nums">
            策略组 ({profile.proxyGroups.length})
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setMixinOpen((v) => !v);
                setCreatingOpen(false);
              }}
              className={`h-6 px-2 rounded border text-xs inline-flex items-center gap-1 transition-colors ${
                mixinOpen
                  ? 'border-app-accent bg-app-accentSoft text-app-accent font-medium'
                  : 'border-app-border bg-app-elevated hover:bg-app-hover text-app-text'
              }`}
            >
              <GitMerge className="w-3 h-3" />
              混入
            </button>
            <button
              type="button"
              onClick={() => {
                setCreatingOpen((v) => !v);
                setMixinOpen(false);
              }}
              className="h-6 px-2 rounded bg-app-accent hover:opacity-90 text-white text-xs font-medium inline-flex items-center gap-0.5"
            >
              <Plus className="w-3.5 h-3.5" />
              新建
            </button>
          </div>
        </div>

        {/* Inline + 新建 Bar */}
        {creatingOpen && (
          <div className="p-2 border-b border-app-border bg-app-elevated flex items-center gap-1.5 shrink-0">
            <input
              type="text"
              autoFocus
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleCreateGroup();
                } else if (e.key === 'Escape') {
                  setCreatingOpen(false);
                }
              }}
              placeholder="策略组名称..."
              className="flex-1 min-w-0 h-6 px-2 rounded bg-app-panel border border-app-border text-xs text-app-text focus:outline-none focus:border-app-accent"
            />
            <button
              type="button"
              onClick={() => void handleCreateGroup()}
              className="h-6 px-2 rounded bg-app-accent text-white text-xs shrink-0"
            >
              确定
            </button>
          </div>
        )}

        {/* Inline 混入 Donor Group Picker */}
        {mixinOpen && (
          <div className="p-2.5 border-b border-app-border bg-app-elevated flex flex-col gap-2 shrink-0">
            {donorProfiles.length === 0 ? (
              <div className="text-xs text-app-faint py-1">无其他配置可混入</div>
            ) : (
              <>
                <select
                  value={donorId}
                  onChange={(e) => {
                    setDonorId(e.target.value);
                    setDonorGroupNames(new Set());
                  }}
                  className="h-7 px-2 rounded bg-app-panel border border-app-border text-xs text-app-text focus:outline-none focus:border-app-accent"
                >
                  {donorProfiles.map((d) => (
                    <option key={d.meta.id} value={d.meta.id}>
                      {d.meta.name}
                    </option>
                  ))}
                </select>

                <div className="max-h-36 overflow-y-auto flex flex-wrap gap-1">
                  {activeDonor?.proxyGroups.map((dg) => {
                    const checked = donorGroupNames.has(dg.name);
                    return (
                      <button
                        key={dg.id}
                        type="button"
                        onClick={() =>
                          setDonorGroupNames((prev) => {
                            const next = new Set(prev);
                            if (next.has(dg.name)) next.delete(dg.name);
                            else next.add(dg.name);
                            return next;
                          })
                        }
                        className={`px-2 py-0.5 rounded border text-[11px] truncate max-w-full transition-colors ${
                          checked
                            ? 'bg-app-accentSoft border-app-accent text-app-accent font-medium'
                            : 'bg-app-panel border-app-border text-app-muted hover:text-app-text'
                        }`}
                      >
                        {dg.name}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between pt-0.5">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-app-muted cursor-pointer">
                    <input
                      type="checkbox"
                      checked={populateNodes}
                      onChange={(e) => setPopulateNodes(e.target.checked)}
                      className="w-3.5 h-3.5 rounded accent-blue-600"
                    />
                    填入当前节点
                  </label>
                  <button
                    type="button"
                    disabled={donorGroupNames.size === 0 || mixinBusy}
                    onClick={() => void handleSubmitMixin()}
                    className="h-6 px-2.5 rounded bg-app-accent text-white text-xs font-medium disabled:opacity-50"
                  >
                    混入 ({donorGroupNames.size})
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {/* Group List */}
        <div className="flex-1 overflow-y-auto divide-y divide-app-border/60">
          {profile.proxyGroups.length === 0 ? (
            <div className="h-32 flex items-center justify-center text-xs text-app-faint">
              暂无策略组
            </div>
          ) : (
            profile.proxyGroups.map((g, idx) => {
              const active = g.id === selectedGroupId;
              return (
                <div
                  key={g.id}
                  onClick={() => setSelectedGroupId(g.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setSelectedGroupId(g.id);
                    setCtxMenu({
                      x: Math.min(e.clientX, window.innerWidth - 130),
                      y: Math.min(e.clientY, window.innerHeight - 60),
                      groupId: g.id,
                    });
                  }}
                  className={`group px-2.5 py-2 flex items-center gap-1.5 cursor-pointer transition-colors ${
                    active ? 'bg-app-active' : 'hover:bg-app-hover/70'
                  } ${!g.enabled ? 'opacity-55' : ''}`}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-app-text truncate">
                        {g.name}
                      </span>
                      {!g.enabled && (
                        <span className="px-1 py-0.2 rounded bg-app-elevated border border-app-border text-[10px] text-app-faint shrink-0">
                          未启用
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 text-[10px] text-app-faint font-mono mt-0.5">
                      <span>{g.type}</span>
                      <span>·</span>
                      <span className="tabular-nums">{g.proxies.length}</span>
                    </div>
                  </div>

                  {/* Reorder Up/Down */}
                  <div
                    className="flex flex-col opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => void handleMoveGroupOrder(idx, -1)}
                      className="p-0.5 text-app-muted hover:text-app-text disabled:opacity-25"
                    >
                      <ChevronUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === profile.proxyGroups.length - 1}
                      onClick={() => void handleMoveGroupOrder(idx, 1)}
                      className="p-0.5 text-app-muted hover:text-app-text disabled:opacity-25"
                    >
                      <ChevronDown className="w-3 h-3" />
                    </button>
                  </div>

                  {/* Inline Enable/Disable Switch */}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={g.enabled}
                    onClick={(e) => {
                      e.stopPropagation();
                      void updateGroupInProfile(
                        g.id,
                        { enabled: !g.enabled },
                        `${!g.enabled ? '启用' : '停用'} ${g.name}`,
                      );
                    }}
                    className={`w-7 h-4 rounded-full p-0.5 transition-colors shrink-0 ${
                      g.enabled ? 'bg-app-accent' : 'bg-app-borderStrong'
                    }`}
                  >
                    <div
                      className={`w-3 h-3 rounded-full bg-white transition-transform ${
                        g.enabled ? 'translate-x-3' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right Detail & Dual-Column Shuttle */}
      {!selectedGroup ? (
        <div className="flex-1 flex items-center justify-center text-xs text-app-faint">
          选择或新建策略组
        </div>
      ) : (
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          {/* Group Header Controls */}
          <div className="p-3 border-b border-app-border bg-app-panel flex flex-col gap-2.5 shrink-0">
            {/* Row 1: Group Name + Emoji Quick-Bar + Delete */}
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={commitNameDraft}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitNameDraft();
                  }
                }}
                className="w-48 h-7 px-2.5 rounded bg-app-elevated border border-app-border text-xs font-semibold text-app-text focus:outline-none focus:border-app-accent"
              />

              <div className="flex items-center gap-0.5 bg-app-elevated border border-app-border rounded px-1 py-0.5">
                {QUICK_EMOJIS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => handleApplyEmoji(em)}
                    className="w-6 h-6 rounded hover:bg-app-hover flex items-center justify-center text-xs transition-colors"
                  >
                    {em}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => void handleDeleteGroup(selectedGroup.id)}
                className="ml-auto h-7 px-2 rounded border border-app-border hover:border-rose-500/40 hover:bg-rose-500/10 text-xs text-app-muted hover:text-rose-500 inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除
              </button>
            </div>

            {/* Row 2: Group Type Pills + Probe URL/Interval */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded bg-app-elevated border border-app-border p-0.5">
                {GROUP_TYPES.map((gt) => {
                  const active = selectedGroup.type === gt;
                  return (
                    <button
                      key={gt}
                      type="button"
                      onClick={() => {
                        if (selectedGroup.type !== gt) {
                          void updateGroupInProfile(
                            selectedGroup.id,
                            { type: gt },
                            `切换类型 ${gt}`,
                          );
                        }
                      }}
                      className={`h-6 px-2.5 rounded text-xs font-mono transition-colors ${
                        active
                          ? 'bg-app-accent text-white font-medium'
                          : 'text-app-muted hover:text-app-text'
                      }`}
                    >
                      {gt}
                    </button>
                  );
                })}
              </div>

              {PROBE_TYPES.has(selectedGroup.type) && (
                <div className="flex items-center gap-1.5 flex-1 min-w-[260px]">
                  <input
                    type="text"
                    value={urlDraft}
                    onChange={(e) => setUrlDraft(e.target.value)}
                    onBlur={() => {
                      const clean =
                        urlDraft.trim() || 'https://www.gstatic.com/generate_204';
                      setUrlDraft(clean);
                      if (clean !== selectedGroup.url) {
                        void updateGroupInProfile(selectedGroup.id, { url: clean });
                      }
                    }}
                    placeholder="https://www.gstatic.com/generate_204"
                    className="flex-1 min-w-0 h-7 px-2 rounded bg-app-elevated border border-app-border font-mono text-xs text-app-text focus:outline-none focus:border-app-accent"
                  />
                  <input
                    type="number"
                    min={60}
                    value={intervalDraft}
                    onChange={(e) => setIntervalDraft(e.target.value)}
                    onBlur={() => {
                      const sec = Math.max(60, Number(intervalDraft) || 300);
                      setIntervalDraft(String(sec));
                      if (sec !== selectedGroup.interval) {
                        void updateGroupInProfile(selectedGroup.id, { interval: sec });
                      }
                    }}
                    className="w-20 h-7 px-2 rounded bg-app-elevated border border-app-border font-mono text-xs text-app-text tabular-nums focus:outline-none focus:border-app-accent"
                    title="间隔(秒)"
                  />
                  <span className="text-[11px] text-app-faint">s</span>
                </div>
              )}
            </div>
          </div>

          {/* Dual-Column Shuttle: 已选成员 <-> 候选池 */}
          <div className="flex-1 min-h-0 p-3 flex items-stretch gap-2 overflow-hidden bg-app-bg/40">
            {/* Left Shuttle Pane: 已选成员 */}
            <div className="flex-1 min-w-0 rounded-lg border border-app-border bg-app-panel flex flex-col overflow-hidden">
              <div className="h-9 px-2.5 border-b border-app-border bg-app-elevated flex items-center justify-between gap-2 shrink-0">
                <span className="text-xs font-semibold text-app-text tabular-nums">
                  已选 ({selectedGroup.proxies.length})
                </span>
                <div className="relative flex-1 max-w-[160px]">
                  <Search className="w-3 h-3 text-app-faint absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={memberSearch}
                    onChange={(e) => setMemberSearch(e.target.value)}
                    placeholder="筛选..."
                    className="w-full h-6 pl-6 pr-5 rounded bg-app-panel border border-app-border text-[11px] text-app-text focus:outline-none focus:border-app-accent"
                  />
                  {memberSearch && (
                    <button
                      type="button"
                      onClick={() => setMemberSearch('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-app-faint hover:text-app-text"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-app-border/60">
                {filteredMembers.length === 0 ? (
                  <div className="h-28 flex items-center justify-center text-xs text-app-faint">
                    无已选成员
                  </div>
                ) : (
                  filteredMembers.map((memberName, idx) => {
                    const checked = checkedMembers.has(memberName);
                    const nodeInfo = nodeMap.get(memberName);
                    const isSubGroup = groupNameSet.has(memberName);
                    const isPolicy = BUILTIN_POLICIES.includes(memberName);
                    const fullIdx = selectedGroup.proxies.indexOf(memberName);

                    return (
                      <div
                        key={memberName}
                        onClick={(e) => {
                          setCheckedMembers((prev) => {
                            const next = new Set(prev);
                            if (e.shiftKey && lastMemberIdxRef.current !== null) {
                              const s = Math.min(lastMemberIdxRef.current, idx);
                              const end = Math.max(lastMemberIdxRef.current, idx);
                              const target = !prev.has(memberName);
                              for (let i = s; i <= end; i += 1) {
                                const nm = filteredMembers[i];
                                if (nm) {
                                  if (target) next.add(nm);
                                  else next.delete(nm);
                                }
                              }
                            } else if (next.has(memberName)) {
                              next.delete(memberName);
                            } else {
                              next.add(memberName);
                            }
                            lastMemberIdxRef.current = idx;
                            return next;
                          });
                        }}
                        onDoubleClick={() => removeMembersFromGroup([memberName])}
                        className={`group h-8 px-2 flex items-center gap-1.5 text-xs cursor-pointer transition-colors ${
                          checked ? 'bg-app-active' : 'hover:bg-app-hover/70'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {}}
                          className="w-3.5 h-3.5 rounded accent-blue-600 pointer-events-none shrink-0"
                        />

                        <span className="flex-1 min-w-0 truncate text-app-text">
                          {memberName}
                        </span>

                        {nodeInfo?.relay && (
                          <span
                            className="px-1 py-0.2 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 text-[10px] shrink-0"
                            title={`中转: ${nodeInfo.relay}`}
                          >
                            ⛓
                          </span>
                        )}

                        {isSubGroup && (
                          <span className="px-1 py-0.2 rounded bg-app-elevated border border-app-border text-[10px] text-app-muted shrink-0">
                            组
                          </span>
                        )}

                        {isPolicy && (
                          <span className="px-1 py-0.2 rounded bg-app-elevated border border-app-border font-mono text-[10px] text-app-faint shrink-0">
                            内置
                          </span>
                        )}

                        <div
                          className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            disabled={fullIdx <= 0}
                            onClick={() => moveMemberOrder(memberName, -1)}
                            className="p-0.5 rounded hover:bg-app-elevated text-app-muted hover:text-app-text disabled:opacity-25"
                          >
                            <ChevronUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={fullIdx < 0 || fullIdx >= selectedGroup.proxies.length - 1}
                            onClick={() => moveMemberOrder(memberName, 1)}
                            className="p-0.5 rounded hover:bg-app-elevated text-app-muted hover:text-app-text disabled:opacity-25"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeMembersFromGroup([memberName])}
                            className="p-0.5 rounded hover:bg-rose-500/10 text-app-muted hover:text-rose-500"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Center Shuttle Buttons */}
            <div className="w-9 shrink-0 flex flex-col items-center justify-center gap-1.5">
              <button
                type="button"
                disabled={checkedCandidates.size === 0}
                onClick={() => addCandidatesToGroup(Array.from(checkedCandidates))}
                className="w-8 h-8 rounded border border-app-border bg-app-panel hover:bg-app-hover text-app-text flex items-center justify-center disabled:opacity-35 transition-colors"
                title="加入所选"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={candidatePool.length === 0}
                onClick={() => addCandidatesToGroup(candidatePool.map((c) => c.name))}
                className="w-8 h-8 rounded border border-app-border bg-app-panel hover:bg-app-hover text-app-muted hover:text-app-text flex items-center justify-center disabled:opacity-35 transition-colors"
                title="全部加入"
              >
                <ChevronsLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={checkedMembers.size === 0}
                onClick={() => removeMembersFromGroup(Array.from(checkedMembers))}
                className="w-8 h-8 rounded border border-app-border bg-app-panel hover:bg-app-hover text-app-text flex items-center justify-center disabled:opacity-35 transition-colors"
                title="移除所选"
              >
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            {/* Right Shuttle Pane: 候选池 */}
            <div className="flex-1 min-w-0 rounded-lg border border-app-border bg-app-panel flex flex-col overflow-hidden">
              <div className="px-2.5 py-1.5 border-b border-app-border bg-app-elevated flex flex-wrap items-center justify-between gap-1.5 shrink-0">
                <div className="flex items-center gap-1">
                  <span className="text-xs font-semibold text-app-text tabular-nums mr-1">
                    候选 ({candidatePool.length})
                  </span>
                  {(
                    [
                      ['all', '全部'],
                      ['node', '节点'],
                      ['group', '策略组'],
                      ['policy', '内置'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setCandidateTab(key)}
                      className={`h-5 px-1.5 rounded text-[11px] transition-colors ${
                        candidateTab === key
                          ? 'bg-app-accent text-white font-medium'
                          : 'text-app-muted hover:text-app-text'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="relative w-36">
                  <Search className="w-3 h-3 text-app-faint absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={candidateSearch}
                    onChange={(e) => setCandidateSearch(e.target.value)}
                    placeholder="筛选 / 正则..."
                    className="w-full h-6 pl-6 pr-5 rounded bg-app-panel border border-app-border text-[11px] text-app-text focus:outline-none focus:border-app-accent"
                  />
                  {candidateSearch && (
                    <button
                      type="button"
                      onClick={() => setCandidateSearch('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-app-faint hover:text-app-text"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-app-border/60">
                {candidatePool.length === 0 ? (
                  <div className="h-28 flex items-center justify-center text-xs text-app-faint">
                    无候选成员
                  </div>
                ) : (
                  candidatePool.map((item, idx) => {
                    const checked = checkedCandidates.has(item.name);
                    return (
                      <div
                        key={`${item.kind}-${item.name}`}
                        onClick={(e) => {
                          setCheckedCandidates((prev) => {
                            const next = new Set(prev);
                            if (e.shiftKey && lastCandidateIdxRef.current !== null) {
                              const s = Math.min(lastCandidateIdxRef.current, idx);
                              const end = Math.max(lastCandidateIdxRef.current, idx);
                              const target = !prev.has(item.name);
                              for (let i = s; i <= end; i += 1) {
                                const c = candidatePool[i];
                                if (c) {
                                  if (target) next.add(c.name);
                                  else next.delete(c.name);
                                }
                              }
                            } else if (next.has(item.name)) {
                              next.delete(item.name);
                            } else {
                              next.add(item.name);
                            }
                            lastCandidateIdxRef.current = idx;
                            return next;
                          });
                        }}
                        onDoubleClick={() => addCandidatesToGroup([item.name])}
                        className={`group h-8 px-2 flex items-center gap-1.5 text-xs cursor-pointer transition-colors ${
                          checked ? 'bg-app-active' : 'hover:bg-app-hover/70'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {}}
                          className="w-3.5 h-3.5 rounded accent-blue-600 pointer-events-none shrink-0"
                        />

                        <span className="flex-1 min-w-0 truncate text-app-text">
                          {item.name}
                        </span>

                        {item.relay && (
                          <span
                            className="px-1 py-0.2 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 text-[10px] shrink-0"
                            title={`中转: ${item.relay}`}
                          >
                            ⛓
                          </span>
                        )}

                        {item.kind === 'group' && (
                          <span className="px-1 py-0.2 rounded bg-app-elevated border border-app-border text-[10px] text-app-muted shrink-0">
                            组
                          </span>
                        )}

                        {item.kind === 'policy' && (
                          <span className="px-1 py-0.2 rounded bg-app-elevated border border-app-border font-mono text-[10px] text-app-faint shrink-0">
                            内置
                          </span>
                        )}

                        {item.proto && (
                          <span className="font-mono text-[10px] text-app-faint shrink-0">
                            {item.proto}
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            addCandidatesToGroup([item.name]);
                          }}
                          className="p-0.5 rounded hover:bg-app-accentSoft text-app-muted hover:text-app-accent opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                          title="加入"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Left-Column Group Context Menu */}
      {ctxMenu && (
        <div
          style={{ top: ctxMenu.y, left: ctxMenu.x }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-28 py-1 rounded-lg border border-app-borderStrong bg-app-panel shadow-xl text-xs"
        >
          <button
            type="button"
            onClick={() => void handleDeleteGroup(ctxMenu.groupId)}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-rose-500/10 text-rose-500"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>删除</span>
          </button>
        </div>
      )}
    </div>
  );
}

export default GroupsShuttleView;
