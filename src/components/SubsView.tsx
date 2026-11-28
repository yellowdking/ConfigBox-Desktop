import React, { useState } from 'react';
import { Edit3, Plus, RefreshCw, Rss, Trash2, X } from 'lucide-react';
import type { NodeSubscription, PoolSnapshot } from '../types';

export interface SubsViewProps {
  snapshot: PoolSnapshot;
  onUpsertSub: (sub: NodeSubscription, fetchNow: boolean) => Promise<void>;
  onRefreshSub: (subId: string) => Promise<void>;
  onRefreshAllSubs: () => Promise<void>;
  onDeleteSub: (subId: string, removeNodes: boolean) => Promise<void>;
  onRefreshProfileSub: (profileId: string) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0B';
  const units = ['B', 'K', 'M', 'G', 'T'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)}${units[idx]}`;
}

function parseUserinfoSummary(userinfo: string): string {
  if (!userinfo) return '-';
  const map: Record<string, number> = {};
  for (const part of userinfo.split(';')) {
    const [k, v] = part.split('=').map((s) => s.trim());
    if (k && v && !Number.isNaN(Number(v))) {
      map[k.toLowerCase()] = Number(v);
    }
  }
  const used = (map.upload || 0) + (map.download || 0);
  const total = map.total || 0;
  if (total > 0) {
    return `${formatBytes(used)} / ${formatBytes(total)}`;
  }
  if (used > 0) {
    return formatBytes(used);
  }
  return '-';
}

function formatTime(ts: number): string {
  if (!ts) return '-';
  const d = new Date(ts > 1e12 ? ts : ts * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}`;
}

export const SubsView: React.FC<SubsViewProps> = ({
  snapshot,
  onUpsertSub,
  onRefreshSub,
  onRefreshAllSubs,
  onDeleteSub,
  onRefreshProfileSub,
}) => {
  const active = snapshot.activeProfile;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [prefix, setPrefix] = useState('');
  const [autoGroups, setAutoGroups] = useState<string[]>([]);

  const [busySubId, setBusySubId] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [saving, setSaving] = useState(false);

  if (!active) {
    return (
      <div className="h-full flex items-center justify-center text-app-muted text-[13px]">
        未选择配置
      </div>
    );
  }

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setUrl('');
    setPrefix('');
    setAutoGroups([]);
  };

  const startEdit = (sub: NodeSubscription) => {
    setEditingId(sub.id);
    setName(sub.name);
    setUrl(sub.url);
    setPrefix(sub.namePrefix);
    setAutoGroups(sub.autoAddToGroups);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUrl = url.trim();
    if (!trimmedUrl || saving) return;
    setSaving(true);
    try {
      const existing = active.nodeSubscriptions.find((s) => s.id === editingId);
      const sub: NodeSubscription = {
        id: existing?.id || `sub-${Date.now()}`,
        name: name.trim() || `订阅 ${active.nodeSubscriptions.length + 1}`,
        url: trimmedUrl,
        namePrefix: prefix.trim(),
        autoAddToGroups: autoGroups,
        lastUpdatedAt: existing?.lastUpdatedAt || 0,
        nodeCount: existing?.nodeCount || 0,
        userinfo: existing?.userinfo || '',
      };
      await onUpsertSub(sub, true);
      resetForm();
    } finally {
      setSaving(false);
    }
  };

  const toggleGroup = (gName: string) => {
    setAutoGroups((prev) =>
      prev.includes(gName) ? prev.filter((x) => x !== gName) : [...prev, gName],
    );
  };

  const enabledGroups = active.proxyGroups.filter((g) => g.enabled);

  return (
    <div className="h-full flex flex-col bg-app-bg overflow-hidden">
      {/* Header + Inline Add/Edit Form */}
      <div className="p-3 bg-app-panel border-b border-app-border space-y-2.5 shrink-0">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Rss className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <span className="font-semibold text-[13px] text-app-text">
              订阅源 · {active.meta.name}
            </span>
          </div>

          <button
            type="button"
            disabled={active.nodeSubscriptions.length === 0 || refreshingAll}
            onClick={async () => {
              setRefreshingAll(true);
              try {
                await onRefreshAllSubs();
              } finally {
                setRefreshingAll(false);
              }
            }}
            className="h-7 px-2.5 inline-flex items-center gap-1.5 rounded text-[12px] font-medium bg-app-elevated hover:bg-app-hover border border-app-border text-app-text disabled:opacity-45"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshingAll ? 'animate-spin' : ''}`} />
            <span>全部更新</span>
          </button>
        </div>

        {/* Inline Add/Edit Bar */}
        <form onSubmit={handleSubmit} className="space-y-2">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="名称"
              className="w-32 h-7 px-2 text-[12px] rounded bg-app-elevated border border-app-border focus:border-blue-500 text-app-text outline-none"
            />
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://..."
              className="flex-1 min-w-0 h-7 px-2.5 text-[12px] font-mono rounded bg-app-elevated border border-app-border focus:border-blue-500 text-app-text outline-none"
            />
            <input
              type="text"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder="前缀 (可选)"
              className="w-28 h-7 px-2 text-[12px] rounded bg-app-elevated border border-app-border focus:border-blue-500 text-app-text outline-none"
            />
            <button
              type="submit"
              disabled={!url.trim() || saving}
              className="h-7 px-3 inline-flex items-center gap-1 rounded text-[12px] font-medium bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{saving ? '拉取中' : editingId ? '保存更新' : '添加'}</span>
            </button>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="h-7 w-7 inline-flex items-center justify-center rounded bg-app-elevated border border-app-border text-app-muted hover:text-app-text"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {enabledGroups.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] text-app-muted shrink-0">自动入组:</span>
              {enabledGroups.map((g) => {
                const selected = autoGroups.includes(g.name);
                return (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => toggleGroup(g.name)}
                    className={`h-5 px-2 rounded-full text-[11px] border transition-colors ${
                      selected
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'bg-app-elevated border-app-border text-app-muted hover:text-app-text'
                    }`}
                  >
                    {g.name}
                  </button>
                );
              })}
            </div>
          )}
        </form>
      </div>

      {/* Subscriptions Table */}
      <div className="flex-1 overflow-auto p-3 space-y-2">
        {active.meta.subscriptionUrl && (
          <div className="px-3 py-2 rounded-md bg-app-panel border border-app-border flex items-center justify-between gap-3">
            <div className="min-w-0 flex items-center gap-2">
              <span className="px-1.5 py-0.5 rounded text-[11px] bg-blue-600/10 text-blue-600 dark:text-blue-400 font-medium shrink-0">
                主订阅
              </span>
              <span className="font-mono text-[12px] text-app-muted truncate">
                {active.meta.subscriptionUrl}
              </span>
            </div>
            <div className="flex items-center gap-3 shrink-0 text-[12px]">
              {active.meta.subscriptionUserinfo && (
                <span className="tabular-nums text-app-muted">
                  {parseUserinfoSummary(active.meta.subscriptionUserinfo)}
                </span>
              )}
              <button
                type="button"
                onClick={async () => {
                  setBusySubId('__main__');
                  try {
                    await onRefreshProfileSub(active.meta.id);
                  } finally {
                    setBusySubId(null);
                  }
                }}
                className="h-6 px-2 inline-flex items-center gap-1 rounded bg-app-elevated hover:bg-app-hover border border-app-border text-app-text text-[11px]"
              >
                <RefreshCw
                  className={`w-3 h-3 ${busySubId === '__main__' ? 'animate-spin' : ''}`}
                />
                <span>更新</span>
              </button>
            </div>
          </div>
        )}

        <div className="rounded-md bg-app-panel border border-app-border overflow-hidden">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr className="h-8 border-b border-app-border bg-app-elevated/60 text-app-muted font-medium">
                <th className="px-3">名称</th>
                <th className="px-2">前缀</th>
                <th className="px-2">自动入组</th>
                <th className="px-2 text-right">节点</th>
                <th className="px-2 text-right">用量</th>
                <th className="px-2 text-right">更新时间</th>
                <th className="px-3 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-app-border/60">
              {active.nodeSubscriptions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-app-muted">
                    暂无订阅源
                  </td>
                </tr>
              ) : (
                active.nodeSubscriptions.map((sub) => {
                  const isBusy = busySubId === sub.id;
                  return (
                    <tr key={sub.id} className="h-9 hover:bg-app-hover/60">
                      <td className="px-3 font-medium text-app-text max-w-[180px] truncate">
                        <div>{sub.name}</div>
                      </td>
                      <td className="px-2 font-mono text-app-muted">
                        {sub.namePrefix || '-'}
                      </td>
                      <td className="px-2 max-w-[200px]">
                        <div className="flex flex-wrap gap-1">
                          {sub.autoAddToGroups.length === 0 ? (
                            <span className="text-app-faint">-</span>
                          ) : (
                            sub.autoAddToGroups.map((g) => (
                              <span
                                key={g}
                                className="px-1.5 py-0.5 rounded text-[11px] bg-app-elevated border border-app-border text-app-muted"
                              >
                                {g}
                              </span>
                            ))
                          )}
                        </div>
                      </td>
                      <td className="px-2 text-right tabular-nums text-app-text">
                        {sub.nodeCount}
                      </td>
                      <td className="px-2 text-right tabular-nums text-app-muted">
                        {parseUserinfoSummary(sub.userinfo)}
                      </td>
                      <td className="px-2 text-right tabular-nums text-app-muted">
                        {formatTime(sub.lastUpdatedAt)}
                      </td>
                      <td className="px-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={async () => {
                              setBusySubId(sub.id);
                              try {
                                await onRefreshSub(sub.id);
                              } finally {
                                setBusySubId(null);
                              }
                            }}
                            title="更新"
                            className="h-6 px-2 inline-flex items-center gap-1 rounded bg-app-elevated hover:bg-app-hover border border-app-border text-app-text text-[11px]"
                          >
                            <RefreshCw
                              className={`w-3 h-3 ${isBusy ? 'animate-spin' : ''}`}
                            />
                            <span>更新</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => startEdit(sub)}
                            title="编辑"
                            className="h-6 w-6 inline-flex items-center justify-center rounded text-app-muted hover:text-app-text hover:bg-app-hover"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onDeleteSub(sub.id, true)}
                            title="删除订阅及节点"
                            className="h-6 w-6 inline-flex items-center justify-center rounded text-rose-600 dark:text-rose-400 hover:bg-rose-500/10"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
