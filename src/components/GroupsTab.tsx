import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  GitMerge,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  GroupsTabProps,
  ProxyGroupEntry,
  SplitProfile,
} from '../types';
import { MixinModal } from './MixinModal';

const GROUP_TYPES: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'select', label: '手动选择' },
  { key: 'url-test', label: '自动测速' },
  { key: 'fallback', label: '故障转移' },
  { key: 'load-balance', label: '负载均衡' },
  { key: 'smart', label: '智能选择' },
];

const PROBE_TYPES = new Set(['url-test', 'fallback', 'load-balance', 'smart']);

const EMOJI_CATEGORIES: ReadonlyArray<{
  name: string;
  emojis: ReadonlyArray<string>;
}> = [
  {
    name: '常用',
    emojis: ['🚀', '✈️', '⚡', '♻️', '🎯', '🏠', '🛡️', '🔒', '🔗', '⭐', '🔥', '💎'],
  },
  {
    name: '地区',
    emojis: ['🇭🇰', '🇸🇬', '🇯🇵', '🇺🇸', '🇬🇧', '🇩🇪', '🇹🇼', '🇰🇷', '🇫🇷', '🇳🇱', '🇨🇦', '🌍'],
  },
  {
    name: '场景',
    emojis: ['🤖', '🎬', '📺', '🎮', '🎵', '💬', '☁️', '💼', '🛒', '📰', '📡', '🍎'],
  },
];

const ALL_QUICK_EMOJIS = EMOJI_CATEGORIES.flatMap((c) => c.emojis);

const DEFAULT_BASE_YAML = [
  'mixed-port: 7890',
  'allow-lan: false',
  'mode: rule',
  'log-level: info',
  'ipv6: true',
  'unified-delay: true',
  'tcp-concurrent: true',
].join('\n');

function shortId(): string {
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

function hasDynamicGroupYaml(rawYaml: string): boolean {
  if (!rawYaml.trim()) return false;
  const lines = rawYaml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^include-all(-proxies|-providers)?\s*:\s*true(\s+#.*)?$/i.test(trimmed)) {
      return true;
    }
    const useMatch = trimmed.match(/^use\s*:\s*(.*)$/);
    if (useMatch) {
      const inline = useMatch[1].replace(/#.*$/, '').trim();
      if (inline && inline !== '[]' && inline !== 'null' && inline !== '~') {
        return true;
      }
      for (let j = i + 1; j < lines.length; j += 1) {
        const sub = lines[j].trim();
        if (!sub || sub.startsWith('#')) continue;
        if (sub.startsWith('-')) return true;
        break;
      }
    }
  }
  return false;
}

function buildGroupWithRawYaml(
  base: ProxyGroupEntry,
  patch: {
    name: string;
    type: string;
    proxies: string[];
    url: string | null;
    interval: number | null;
  },
): ProxyGroupEntry {
  const cleanName = patch.name.trim() || base.name || '策略组';
  const cleanType = patch.type.trim() || 'select';
  const distinctMembers = Array.from(new Set(patch.proxies));
  const hasDynamic = hasDynamicGroupYaml(base.rawYaml || '');
  const cleanProxies =
    distinctMembers.length === 0 && !hasDynamic ? ['DIRECT'] : distinctMembers;

  const isProbe = PROBE_TYPES.has(cleanType);
  const effectiveUrl = isProbe
    ? patch.url?.trim() || 'https://www.gstatic.com/generate_204'
    : null;
  const effectiveInterval = isProbe
    ? Math.max(60, Number(patch.interval) || 300)
    : null;

  const extraLines: string[] = [];
  if (base.rawYaml && base.rawYaml.trim()) {
    const rawLines = base.rawYaml.split(/\r?\n/);
    let skippingManaged = false;
    for (const line of rawLines) {
      const isTop =
        line.length > 0 &&
        line[0] !== ' ' &&
        line[0] !== '\t' &&
        !line.startsWith('-');
      if (isTop) {
        skippingManaged = /^(name|type|proxies|url|interval)\s*:/.test(line);
      }
      if (!skippingManaged && line.trim()) {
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
  extraLines.forEach((l) => outLines.push(l));

  return {
    ...base,
    name: cleanName,
    type: cleanType,
    proxies: cleanProxies,
    url: effectiveUrl,
    interval: effectiveInterval,
    rawYaml: outLines.join('\n'),
  };
}

function applyLeadingEmoji(currentName: string, emoji: string): string {
  let rest = currentName.trimStart();
  for (const known of ALL_QUICK_EMOJIS) {
    if (rest === known) {
      rest = '';
      break;
    }
    if (rest.startsWith(`${known} `)) {
      rest = rest.slice(known.length).trimStart();
      break;
    }
  }
  return rest ? `${emoji} ${rest}` : `${emoji} `;
}

export function GroupsTab({
  snapshot,
  onSaveProfile,
  onMixinGroups,
  onNotify,
}: GroupsTabProps) {
  const active = snapshot.activeProfile;
  const activeId = active?.meta.id ?? '';
  const groups = active?.proxyGroups ?? [];
  const proxies = active?.proxies ?? [];

  const [editingGroup, setEditingGroup] = useState<ProxyGroupEntry | null>(null);
  const [isNewGroup, setIsNewGroup] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState<ProxyGroupEntry | null>(null);
  const [disablingGroup, setDisablingGroup] = useState<ProxyGroupEntry | null>(null);
  const [showMixinModal, setShowMixinModal] = useState(false);

  const donorProfiles = useMemo(
    () =>
      snapshot.allProfiles.filter(
        (p) => p.meta.id !== activeId && p.proxyGroups.length > 0,
      ),
    [snapshot.allProfiles, activeId],
  );

  const relayedNodeNames = useMemo(
    () =>
      new Set(
        proxies
          .filter((n) => Boolean(n.dialerProxy?.trim()))
          .map((n) => n.name),
      ),
    [proxies],
  );

  const relayRefCountByGroup = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of proxies) {
      const target = n.dialerProxy?.trim();
      if (!target) continue;
      map.set(target, (map.get(target) ?? 0) + 1);
    }
    return map;
  }, [proxies]);

  const enabledCount = useMemo(
    () => groups.filter((g) => g.enabled).length,
    [groups],
  );

  useEffect(() => {
    if (!deletingGroup && !disablingGroup) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (deletingGroup) setDeletingGroup(null);
        else if (disablingGroup) setDisablingGroup(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deletingGroup, disablingGroup]);

  const openCreateGroup = (defaultEmoji = '🏠 ') => {
    setIsNewGroup(true);
    setEditingGroup({
      id: shortId(),
      name: defaultEmoji,
      type: 'select',
      proxies: [],
      url: null,
      interval: null,
      rawYaml: '',
      enabled: true,
    });
  };

  const commitToggleEnabled = async (groupId: string) => {
    if (!active) return;
    const nextGroups = active.proxyGroups.map((g) =>
      g.id === groupId ? { ...g, enabled: !g.enabled } : g,
    );
    await onSaveProfile({ ...active, proxyGroups: nextGroups });
  };

  const handleToggleEnabled = async (group: ProxyGroupEntry) => {
    if (group.enabled) {
      const refCount = relayRefCountByGroup.get(group.name) ?? 0;
      if (refCount > 0) {
        setDisablingGroup(group);
        return;
      }
    }
    await commitToggleEnabled(group.id);
  };

  const handleMoveGroup = async (
    groupId: string,
    mode: 'up' | 'down' | 'top' | 'bottom',
  ) => {
    if (!active) return;
    const idx = active.proxyGroups.findIndex((g) => g.id === groupId);
    if (idx < 0) return;
    const targetIdx =
      mode === 'top'
        ? 0
        : mode === 'bottom'
          ? active.proxyGroups.length - 1
          : mode === 'up'
            ? idx - 1
            : idx + 1;
    if (targetIdx < 0 || targetIdx >= active.proxyGroups.length || targetIdx === idx) {
      return;
    }
    const nextGroups = [...active.proxyGroups];
    const [moved] = nextGroups.splice(idx, 1);
    nextGroups.splice(targetIdx, 0, moved);
    await onSaveProfile({ ...active, proxyGroups: nextGroups });
  };

  const handleDeleteGroup = async (group: ProxyGroupEntry) => {
    if (!active) return;
    const remainingGroups = active.proxyGroups
      .filter((g) => g.id !== group.id)
      .map((g) => ({
        ...g,
        proxies: g.proxies.filter((m) => m !== group.name),
      }));
    const nextProxies = active.proxies.map((n) =>
      n.dialerProxy === group.name ? { ...n, dialerProxy: null } : n,
    );
    const nextSubs = active.nodeSubscriptions.map((s) => ({
      ...s,
      autoAddToGroups: s.autoAddToGroups.filter((g) => g !== group.name),
    }));
    const ok = await onSaveProfile({
      ...active,
      proxyGroups: remainingGroups,
      proxies: nextProxies,
      nodeSubscriptions: nextSubs,
    });
    if (ok) onNotify('已删除策略组');
  };

  const handleSaveGroup = async (
    base: ProxyGroupEntry,
    creating: boolean,
    patch: {
      name: string;
      type: string;
      members: string[];
      url: string | null;
      interval: number | null;
    },
  ): Promise<boolean> => {
    if (!active) {
      const now = Date.now();
      const built = buildGroupWithRawYaml(base, {
        name: patch.name,
        type: patch.type,
        proxies: patch.members,
        url: patch.url,
        interval: patch.interval,
      });
      const blankWithGroup: SplitProfile = {
        meta: {
          id: shortId(),
          name: '自建配置',
          subscriptionUrl: '',
          alias: '',
          createdAt: now,
          updatedAt: now,
          nodeCount: 0,
          groupCount: 1,
          ruleCount: 1,
          relayBoundCount: 0,
          subscriptionCount: 0,
          isComposed: false,
          baseProfileName: '',
          subscriptionUserinfo: '',
        },
        baseConfigYaml: DEFAULT_BASE_YAML,
        proxies: [],
        proxyGroups: [built],
        rules: [
          {
            id: shortId(),
            type: 'MATCH',
            payload: '',
            target: built.name,
            noResolve: false,
            enabled: true,
          },
        ],
        ruleProvidersYaml: '',
        nodeSubscriptions: [],
      };
      const ok = await onSaveProfile(blankWithGroup);
      if (ok) onNotify('已创建策略组');
      return ok;
    }

    const otherNames = new Set(
      active.proxyGroups
        .filter((g) => creating || g.id !== base.id)
        .map((g) => g.name),
    );
    let finalName = patch.name.trim() || '策略组';
    if (otherNames.has(finalName)) {
      let idx = 2;
      while (otherNames.has(`${finalName} (${idx})`)) idx += 1;
      finalName = `${finalName} (${idx})`;
    }

    const built = buildGroupWithRawYaml(base, {
      name: finalName,
      type: patch.type,
      proxies: patch.members,
      url: patch.url,
      interval: patch.interval,
    });

    if (creating) {
      const ok = await onSaveProfile({
        ...active,
        proxyGroups: [...active.proxyGroups, built],
      });
      if (ok) onNotify('已新建策略组');
      return ok;
    }

    const renamed = finalName !== base.name;
    const nextGroups = active.proxyGroups.map((g) => {
      if (g.id === base.id) return built;
      if (!renamed) return g;
      return {
        ...g,
        proxies: g.proxies.map((m) => (m === base.name ? finalName : m)),
      };
    });
    const nextRules = renamed
      ? active.rules.map((r) =>
          r.target === base.name ? { ...r, target: finalName } : r,
        )
      : active.rules;
    const nextProxies = renamed
      ? active.proxies.map((n) =>
          n.dialerProxy === base.name ? { ...n, dialerProxy: finalName } : n,
        )
      : active.proxies;
    const nextSubs = renamed
      ? active.nodeSubscriptions.map((s) => ({
          ...s,
          autoAddToGroups: s.autoAddToGroups.map((g) =>
            g === base.name ? finalName : g,
          ),
        }))
      : active.nodeSubscriptions;

    const ok = await onSaveProfile({
      ...active,
      proxyGroups: nextGroups,
      rules: nextRules,
      proxies: nextProxies,
      nodeSubscriptions: nextSubs,
    });
    if (ok) onNotify('已保存策略组');
    return ok;
  };

  return (
    <div className="space-y-3">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-[#334B68]">
          共 {groups.length} 个策略组（启用 {enabledCount} 个）
        </span>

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
            onClick={() => openCreateGroup('🏠 ')}
            className="h-8 px-3.5 rounded-lg bg-[#007AFF] hover:bg-[#0062CC] text-white text-[12px] font-medium inline-flex items-center gap-1 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建策略组</span>
          </button>
        </div>
      </div>

      {/* Group Cards */}
      {groups.length === 0 ? (
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 flex flex-col items-start gap-3">
          <div className="text-[15px] font-semibold text-[#0B192E]">
            暂无策略组
          </div>
          <button
            type="button"
            onClick={() => openCreateGroup('🚀 ')}
            className="h-9 px-4 rounded-xl bg-[#007AFF] hover:bg-[#0062CC] text-white text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>新建策略组</span>
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {groups.map((group, idx) => {
            const isDynamic = hasDynamicGroupYaml(group.rawYaml);
            const preview =
              group.proxies.length === 0 && isDynamic
                ? '动态节点'
                : `${group.proxies.length} 项` +
                  (group.proxies.length > 0
                    ? ` · ${group.proxies.slice(0, 6).join(' · ')}${
                        group.proxies.length > 6 ? ' …' : ''
                      }`
                    : '');
            const relayRefs = relayRefCountByGroup.get(group.name) ?? 0;

            return (
              <div
                key={group.id}
                onClick={() => {
                  setIsNewGroup(false);
                  setEditingGroup(group);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setDeletingGroup(group);
                }}
                className={`bg-white border border-[#E2E8F0] hover:border-slate-300 rounded-xl px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer transition-all ${
                  group.enabled ? '' : '!bg-white/45'
                }`}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[15px] font-semibold text-[#0B192E] truncate max-w-[360px]">
                      {group.name}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#007AFF]/12 text-[#0062CC] font-mono text-[12px] font-semibold shrink-0">
                      {group.type}
                    </span>
                    {!group.enabled && (
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-[#334B68] text-[12px] font-medium shrink-0">
                        未启用
                      </span>
                    )}
                    {!group.enabled && relayRefs > 0 && (
                      <span className="px-2 py-0.5 rounded bg-[#FEF3C7] text-[#D97706] text-[12px] font-semibold shrink-0">
                        {relayRefs} 个中转引用
                      </span>
                    )}
                  </div>

                  <div className="text-[12px] text-[#334B68] truncate">
                    {preview}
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
                    aria-checked={group.enabled}
                    onClick={() => void handleToggleEnabled(group)}
                    title={group.enabled ? '停用策略组' : '启用策略组'}
                    className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors mr-1.5 ${
                      group.enabled ? 'bg-[#059669]' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                        group.enabled ? 'translate-x-4' : 'translate-x-0.5'
                      }`}
                    />
                  </button>

                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => void handleMoveGroup(group.id, 'top')}
                    title="置顶"
                    className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                  >
                    <ArrowUpToLine className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => void handleMoveGroup(group.id, 'up')}
                    title="上移"
                    className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                  >
                    <ArrowUp className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    disabled={idx === groups.length - 1}
                    onClick={() => void handleMoveGroup(group.id, 'down')}
                    title="下移"
                    className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                  >
                    <ArrowDown className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    disabled={idx === groups.length - 1}
                    onClick={() => void handleMoveGroup(group.id, 'bottom')}
                    title="置底"
                    className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E] hover:bg-[#F8FAFC] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                  >
                    <ArrowDownToLine className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setDeletingGroup(group)}
                    title="删除策略组"
                    className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#DC2626] hover:bg-[#FEE2E2]/60 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Mixin Modal */}
      {showMixinModal && donorProfiles.length > 0 && (
        <MixinModal
          mode="groups"
          donorProfiles={donorProfiles}
          onClose={() => setShowMixinModal(false)}
          onConfirm={async (donorId, groupNames, _ruleIds, populateNodes) =>
            onMixinGroups(donorId, groupNames, populateNodes)
          }
        />
      )}

      {/* Disable Group Relay Warning Modal */}
      {disablingGroup && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDisablingGroup(null);
          }}
        >
          <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <h3 className="text-[16px] font-semibold text-[#0B192E]">
                停用策略组
              </h3>
              <button
                type="button"
                onClick={() => setDisablingGroup(null)}
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-2 text-[13px] text-[#0B192E] leading-relaxed">
              <div>确定停用策略组「{disablingGroup.name}」？</div>
              <div className="px-3 py-2 rounded-xl bg-[#FEF3C7] text-[#D97706] text-[12px] font-medium">
                仍有 {relayRefCountByGroup.get(disablingGroup.name) ?? 0} 个节点以此为中转，停用后将直连
              </div>
            </div>
            <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDisablingGroup(null)}
                className="px-3.5 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = disablingGroup.id;
                  setDisablingGroup(null);
                  void commitToggleEnabled(id);
                }}
                className="px-3.5 py-2 rounded-xl text-[13px] font-medium text-white bg-[#D97706] hover:bg-amber-700 transition-colors"
              >
                确认停用
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal (with 改为停用, 取消, 确认删除) */}
      {deletingGroup && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDeletingGroup(null);
          }}
        >
          <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-2xl shadow-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <h3 className="text-[16px] font-semibold text-[#0B192E]">
                删除策略组
              </h3>
              <button
                type="button"
                onClick={() => setDeletingGroup(null)}
                className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-2 text-[13px] text-[#0B192E] leading-relaxed">
              <div>
                确定永久删除策略组「{deletingGroup.name}」？若暂时不用，可改为停用。
              </div>
              {(relayRefCountByGroup.get(deletingGroup.name) ?? 0) > 0 && (
                <div className="px-3 py-2 rounded-xl bg-[#FEF3C7] text-[#D97706] text-[12px] font-medium">
                  仍有 {relayRefCountByGroup.get(deletingGroup.name)} 个节点以此为中转，停用后将直连
                </div>
              )}
            </div>
            <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-end gap-2">
              {deletingGroup.enabled && (
                <button
                  type="button"
                  onClick={() => {
                    const id = deletingGroup.id;
                    setDeletingGroup(null);
                    void commitToggleEnabled(id);
                  }}
                  className="px-3.5 py-2 rounded-xl text-[13px] font-medium text-[#0062CC] hover:bg-[#007AFF]/12/60 transition-colors"
                >
                  改为停用
                </button>
              )}
              <button
                type="button"
                onClick={() => setDeletingGroup(null)}
                className="px-3.5 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = deletingGroup;
                  setDeletingGroup(null);
                  void handleDeleteGroup(target);
                }}
                className="px-3.5 py-2 rounded-xl text-[13px] font-medium text-white bg-[#DC2626] hover:bg-rose-700 transition-colors"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Group Edit Modal */}
      {editingGroup && (
        <GroupEditModal
          initial={editingGroup}
          isNew={isNewGroup}
          otherGroupNames={groups
            .filter((g) => isNewGroup || g.id !== editingGroup.id)
            .map((g) => g.name)}
          allNodeNames={proxies.map((n) => n.name)}
          relayedNodeNames={relayedNodeNames}
          onClose={() => setEditingGroup(null)}
          onSave={async (patch) => {
            const ok = await handleSaveGroup(editingGroup, isNewGroup, patch);
            if (ok) setEditingGroup(null);
            return ok;
          }}
        />
      )}
    </div>
  );
}

function GroupEditModal({
  initial,
  isNew,
  otherGroupNames,
  allNodeNames,
  relayedNodeNames,
  onClose,
  onSave,
}: {
  initial: ProxyGroupEntry;
  isNew: boolean;
  otherGroupNames: string[];
  allNodeNames: string[];
  relayedNodeNames: Set<string>;
  onClose: () => void;
  onSave: (patch: {
    name: string;
    type: string;
    members: string[];
    url: string | null;
    interval: number | null;
  }) => Promise<boolean>;
}) {
  const [name, setName] = useState(initial.name);
  const [type, setType] = useState(initial.type || 'select');
  const [testUrl, setTestUrl] = useState(
    initial.url ?? 'https://www.gstatic.com/generate_204',
  );
  const [intervalText, setIntervalText] = useState(
    String(initial.interval ?? 300),
  );
  const [emojiCatIdx, setEmojiCatIdx] = useState(0);
  const [candidateSearch, setCandidateSearch] = useState('');
  const [saving, setSaving] = useState(false);

  const hasDynamic = useMemo(
    () => hasDynamicGroupYaml(initial.rawYaml || ''),
    [initial.rawYaml],
  );

  const memberCandidates = useMemo(
    () =>
      Array.from(
        new Set([...otherGroupNames, ...allNodeNames, 'DIRECT', 'REJECT']),
      ),
    [otherGroupNames, allNodeNames],
  );

  const validCandidateSet = useMemo(
    () => new Set(memberCandidates),
    [memberCandidates],
  );

  const [selectedMembers, setSelectedMembers] = useState<string[]>(() =>
    initial.proxies.filter((m) => validCandidateSet.has(m)),
  );

  const filteredCandidates = useMemo(() => {
    const q = candidateSearch.trim().toLowerCase();
    if (!q) return memberCandidates;
    return memberCandidates.filter((c) => c.toLowerCase().includes(q));
  }, [memberCandidates, candidateSearch]);

  const isProbe = PROBE_TYPES.has(type);

  const triggerSave = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      await onSave({
        name: name.trim(),
        type,
        members:
          selectedMembers.length > 0
            ? selectedMembers
            : hasDynamic
              ? []
              : ['DIRECT'],
        url: isProbe ? testUrl : null,
        interval: isProbe ? Number(intervalText) || 300 : null,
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

  const moveMember = (
    idx: number,
    mode: 'up' | 'down' | 'top' | 'bottom',
  ) => {
    const targetIdx =
      mode === 'top'
        ? 0
        : mode === 'bottom'
          ? selectedMembers.length - 1
          : mode === 'up'
            ? idx - 1
            : idx + 1;
    if (
      idx < 0 ||
      targetIdx < 0 ||
      targetIdx >= selectedMembers.length ||
      targetIdx === idx
    ) {
      return;
    }
    const next = [...selectedMembers];
    const [item] = next.splice(idx, 1);
    next.splice(targetIdx, 0, item);
    setSelectedMembers(next);
  };

  const toggleCandidate = (candidate: string) => {
    setSelectedMembers((prev) =>
      prev.includes(candidate)
        ? prev.filter((m) => m !== candidate)
        : [...prev, candidate],
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[1px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-white border border-[#E2E8F0] rounded-2xl shadow-xl flex flex-col max-h-[88vh] overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between shrink-0">
          <h3 className="text-[16px] font-semibold text-[#0B192E]">
            {isNew ? '新建策略组' : '编辑策略组'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-[#334B68] hover:text-[#0B192E]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {/* Quick Emoji Picker */}
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[12px] font-medium text-[#334B68]">
                快捷 Emoji
              </span>
              {EMOJI_CATEGORIES.map((cat, idx) => {
                const sel = emojiCatIdx === idx;
                return (
                  <button
                    key={cat.name}
                    type="button"
                    onClick={() => setEmojiCatIdx(idx)}
                    className={`px-2.5 py-0.5 rounded-lg text-[12px] font-medium border transition-colors ${
                      sel
                        ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                        : 'bg-[#F8FAFC] text-[#334B68] border-[#E2E8F0] hover:text-[#0B192E]'
                    }`}
                  >
                    {cat.name}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {EMOJI_CATEGORIES[emojiCatIdx].emojis.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => setName((cur) => applyLeadingEmoji(cur, emoji))}
                  className="w-9 h-8 rounded-lg bg-[#F8FAFC] hover:bg-[#007AFF]/12/50 border border-[#E2E8F0] hover:border-[#007AFF] text-[17px] flex items-center justify-center transition-colors"
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>

          {/* Group Name */}
          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[#334B68]">
              策略组名称
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="🏠 美国家宽 / 🤖 AI 专用"
              className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#0B192E] placeholder:text-[#334B68]/60 focus:outline-none focus:border-[#007AFF] focus:bg-white"
            />
          </div>

          {/* Group Type Pills */}
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#334B68]">
              策略组类型
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {GROUP_TYPES.map((gt) => {
                const sel = type === gt.key;
                return (
                  <button
                    key={gt.key}
                    type="button"
                    onClick={() => setType(gt.key)}
                    className={`py-1.5 px-2.5 rounded-xl border text-[12px] font-medium transition-colors ${
                      sel
                        ? 'bg-[#007AFF]/12 text-[#0062CC] border-[#007AFF]'
                        : 'bg-[#F8FAFC] text-[#0B192E] border-[#E2E8F0] hover:border-slate-300'
                    }`}
                  >
                    {gt.label} ({gt.key})
                  </button>
                );
              })}
            </div>
          </div>

          {/* Probe URL & Interval */}
          {isProbe && (
            <div className="grid grid-cols-3 gap-2.5">
              <div className="col-span-2 space-y-1">
                <label className="text-[12px] font-medium text-[#334B68]">
                  测速地址 (url)
                </label>
                <input
                  type="text"
                  value={testUrl}
                  onChange={(e) => setTestUrl(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] text-[#0B192E] focus:outline-none focus:border-[#007AFF] focus:bg-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium text-[#334B68]">
                  测速间隔（秒）
                </label>
                <input
                  type="text"
                  value={intervalText}
                  onChange={(e) =>
                    setIntervalText(e.target.value.replace(/\D+/g, ''))
                  }
                  className="w-full h-9 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-[12px] text-[#0B192E] focus:outline-none focus:border-[#007AFF] focus:bg-white"
                />
              </div>
            </div>
          )}

          {/* Ordered Selected Members */}
          {selectedMembers.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-medium text-[#334B68]">
                  已选成员顺序（{selectedMembers.length} 项）
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedMembers([])}
                  className="text-[12px] text-[#334B68] hover:text-[#DC2626]"
                >
                  清空已选
                </button>
              </div>

              <div className="space-y-1 max-h-44 overflow-y-auto pr-1">
                {selectedMembers.map((member, idx) => {
                  const isRelayed = relayedNodeNames.has(member);
                  return (
                    <div
                      key={member}
                      className="px-3 py-1.5 rounded-lg bg-[#ECFDF5]/60 border border-[#059669]/40 flex items-center justify-between gap-2"
                    >
                      <span className="text-[12px] font-medium text-[#0B192E] truncate">
                        {idx + 1}. {isRelayed ? `⛓ ${member}` : member}
                      </span>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveMember(idx, 'top')}
                          title="置顶"
                          className="w-6 h-6 rounded flex items-center justify-center text-[#334B68] hover:text-[#0B192E] disabled:opacity-30"
                        >
                          <ArrowUpToLine className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveMember(idx, 'up')}
                          title="上移"
                          className="w-6 h-6 rounded flex items-center justify-center text-[#334B68] hover:text-[#0B192E] disabled:opacity-30"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === selectedMembers.length - 1}
                          onClick={() => moveMember(idx, 'down')}
                          title="下移"
                          className="w-6 h-6 rounded flex items-center justify-center text-[#334B68] hover:text-[#0B192E] disabled:opacity-30"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === selectedMembers.length - 1}
                          onClick={() => moveMember(idx, 'bottom')}
                          title="置底"
                          className="w-6 h-6 rounded flex items-center justify-center text-[#334B68] hover:text-[#0B192E] disabled:opacity-30"
                        >
                          <ArrowDownToLine className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedMembers((prev) =>
                              prev.filter((m) => m !== member),
                            )
                          }
                          title="移除"
                          className="w-6 h-6 rounded flex items-center justify-center text-[#DC2626] hover:bg-[#FEE2E2]/60"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 2-Column Clickable Candidate Grid */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-[#334B68]">
                点击勾选成员（⛓ 已中转{hasDynamic ? ' · 动态策略组' : ''}）
              </span>
              <div className="flex items-center gap-2.5 text-[12px]">
                {filteredCandidates.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedMembers((prev) =>
                        Array.from(new Set([...prev, ...filteredCandidates])),
                      )
                    }
                    className="font-medium text-[#0062CC] hover:underline"
                  >
                    全选
                  </button>
                )}
                {selectedMembers.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedMembers([])}
                    className="text-[#334B68] hover:text-[#DC2626]"
                  >
                    清空
                  </button>
                )}
              </div>
            </div>

            {memberCandidates.length > 8 && (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#334B68] absolute left-3 inset-y-0 my-auto pointer-events-none" />
                <input
                  type="text"
                  value={candidateSearch}
                  onChange={(e) => setCandidateSearch(e.target.value)}
                  placeholder="筛选候选成员..."
                  className="w-full h-8 pl-8 pr-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[12px] text-[#0B192E] placeholder:text-[#334B68] focus:outline-none focus:border-[#007AFF] focus:bg-white"
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-1.5 max-h-56 overflow-y-auto pr-1">
              {filteredCandidates.map((candidate) => {
                const isSelected = selectedMembers.includes(candidate);
                const label = relayedNodeNames.has(candidate)
                  ? `⛓ ${candidate}`
                  : candidate;

                return (
                  <button
                    key={candidate}
                    type="button"
                    onClick={() => toggleCandidate(candidate)}
                    className={`px-3 py-2 rounded-lg border text-left text-[12px] font-medium truncate transition-colors ${
                      isSelected
                        ? 'bg-[#ECFDF5] border-[#059669] text-[#059669]'
                        : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#0B192E] hover:border-slate-300'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-[#334B68] hover:text-[#0B192E]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!name.trim() || saving}
            onClick={() => void triggerSave()}
            className="px-4 py-2 rounded-xl text-[13px] font-medium text-white bg-[#007AFF] hover:bg-[#0062CC] disabled:opacity-45 transition-colors"
          >
            {saving ? '保存中...' : '保存策略组'}
          </button>
        </div>
      </div>
    </div>
  );
}
