import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Search, Zap, ArrowUpDown, X, Plus } from 'lucide-react';
import type { GlobalPoolViewProps, GlobalPoolNode, LatencyState } from '../../types';

function formatHostPort(server: string, port: number): string {
  const clean = server.trim();
  if (clean.includes(':') && !clean.startsWith('[')) {
    return `[${clean}]:${port}`;
  }
  return `${clean}:${port}`;
}

function formatProtocolLabel(type: string): string {
  const t = type.toLowerCase();
  if (t === 'hysteria2') return 'HY2';
  if (t === 'shadowsocks') return 'SS';
  if (t === 'wireguard') return 'WG';
  return type.toUpperCase();
}

function getProtocolBadgeStyle(type: string): string {
  const t = type.toLowerCase();
  if (t === 'vless') return 'bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20';
  if (t === 'hysteria2' || t === 'hy2' || t === 'hysteria')
    return 'bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20';
  if (t === 'trojan') return 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20';
  if (t === 'vmess') return 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20';
  if (t === 'ss' || t === 'shadowsocks')
    return 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20';
  if (t === 'tuic') return 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20';
  if (t === 'socks5' || t === 'http')
    return 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border-teal-500/20';
  return 'bg-app-elevated text-app-muted border-app-border';
}

function resolvePoolLatency(
  poolLatencies: Record<string, LatencyState>,
  entry: GlobalPoolNode,
): LatencyState | undefined {
  return (
    poolLatencies[entry.key] ??
    poolLatencies[entry.node.id] ??
    poolLatencies[entry.node.name]
  );
}

const ROW_HEIGHT = 32;
const OVERSCAN = 16;

export function GlobalPoolView({
  snapshot,
  poolLatencies,
  testingPool,
  onTestPoolNodes,
  onAddFromPool,
}: GlobalPoolViewProps) {
  const pool = snapshot.globalNodePool;

  const [search, setSearch] = useState('');
  const [originFilter, setOriginFilter] = useState<string>('all');
  const [protoFilter, setProtoFilter] = useState<string>('all');
  const [sortByLatency, setSortByLatency] = useState(false);

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const lastClickedIdxRef = useRef<number | null>(null);

  const [targetProfileId, setTargetProfileId] = useState<string>(
    () => snapshot.activeProfile?.meta.id ?? snapshot.profiles[0]?.id ?? '',
  );
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set());
  const [addingBusy, setAddingBusy] = useState(false);

  // Virtual windowing state for smooth 60fps scrolling on large cross-profile pools
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(640);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const updateHeight = () => setViewportHeight(el.clientHeight || 640);
    updateHeight();
    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep targetProfileId valid & default to activeProfile when initialized
  useEffect(() => {
    const exists = snapshot.profiles.some((p) => p.id === targetProfileId);
    if (!exists) {
      setTargetProfileId(snapshot.activeProfile?.meta.id ?? snapshot.profiles[0]?.id ?? '');
    }
  }, [snapshot.profiles, snapshot.activeProfile?.meta.id, targetProfileId]);

  // Clear stale group picks when target profile changes
  useEffect(() => {
    setSelectedGroups(new Set());
  }, [targetProfileId]);

  // Prune stale selectedKeys when pool changes
  useEffect(() => {
    const valid = new Set(pool.map((e) => e.key));
    setSelectedKeys((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((k) => {
        if (valid.has(k)) next.add(k);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [pool]);

  const origins = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of pool) {
      map.set(item.originProfileName, (map.get(item.originProfileName) ?? 0) + 1);
    }
    return Array.from(map.entries());
  }, [pool]);

  const protocols = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of pool) {
      const k = item.node.type.toLowerCase();
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [pool]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = pool.filter((entry) => {
      if (originFilter !== 'all' && entry.originProfileName !== originFilter) return false;
      if (protoFilter !== 'all' && entry.node.type.toLowerCase() !== protoFilter) return false;
      if (q) {
        const hay = `${entry.node.name} ${entry.node.server}:${entry.node.port} ${entry.originProfileName} ${entry.node.type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!sortByLatency) return list;
    return [...list].sort((a, b) => {
      const la = resolvePoolLatency(poolLatencies, a)?.latencyMs;
      const lb = resolvePoolLatency(poolLatencies, b)?.latencyMs;
      const va = typeof la === 'number' && la >= 0 ? la : Number.MAX_SAFE_INTEGER;
      const vb = typeof lb === 'number' && lb >= 0 ? lb : Number.MAX_SAFE_INTEGER;
      return va - vb;
    });
  }, [pool, search, originFilter, protoFilter, sortByLatency, poolLatencies]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        if (filteredEntries.length > 0) {
          e.preventDefault();
          setSelectedKeys(new Set(filteredEntries.map((it) => it.key)));
        }
      } else if (e.key === 'Escape' && selectedKeys.size > 0) {
        setSelectedKeys(new Set());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filteredEntries, selectedKeys]);

  const handleToggleKey = (key: string, idx: number, shiftKey: boolean) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedIdxRef.current !== null) {
        const start = Math.min(lastClickedIdxRef.current, idx);
        const end = Math.max(lastClickedIdxRef.current, idx);
        const shouldSelect = !prev.has(key);
        for (let i = start; i <= end; i += 1) {
          const item = filteredEntries[i];
          if (item) {
            if (shouldSelect) next.add(item.key);
            else next.delete(item.key);
          }
        }
      } else if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      lastClickedIdxRef.current = idx;
      return next;
    });
  };

  const targetProfile = useMemo(
    () => snapshot.allProfiles.find((p) => p.meta.id === targetProfileId) ?? null,
    [snapshot.allProfiles, targetProfileId],
  );

  const handleAddSelected = async () => {
    if (!targetProfileId || selectedKeys.size === 0 || addingBusy) return;
    setAddingBusy(true);
    try {
      await onAddFromPool(
        Array.from(selectedKeys),
        targetProfileId,
        Array.from(selectedGroups),
      );
      setSelectedKeys(new Set());
    } finally {
      setAddingBusy(false);
    }
  };

  const allFilteredSelected =
    filteredEntries.length > 0 && filteredEntries.every((e) => selectedKeys.has(e.key));
  const someFilteredSelected =
    !allFilteredSelected && filteredEntries.some((e) => selectedKeys.has(e.key));

  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIdx = Math.min(
    filteredEntries.length,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN,
  );
  const visibleSlice = filteredEntries.slice(startIdx, endIdx);
  const topPad = startIdx * ROW_HEIGHT;
  const bottomPad = Math.max(0, (filteredEntries.length - endIdx) * ROW_HEIGHT);

  return (
    <div className="h-full flex flex-col bg-app-panel overflow-hidden relative select-none">
      {/* Toolbar */}
      <div className="px-3 py-2 border-b border-app-border bg-app-panel flex flex-wrap items-center gap-2 shrink-0">
        <div className="relative w-48">
          <Search className="w-3.5 h-3.5 text-app-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索全局节点..."
            className="w-full h-7 pl-7 pr-6 rounded bg-app-elevated border border-app-border text-xs text-app-text placeholder:text-app-faint focus:outline-none focus:border-app-accent"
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

        {/* Source-Profile Filter Pills */}
        <div className="flex items-center gap-1 overflow-x-auto max-w-full py-0.5">
          <button
            type="button"
            onClick={() => {
              setOriginFilter('all');
              setProtoFilter('all');
            }}
            className={`h-6 px-2 rounded text-xs whitespace-nowrap transition-colors ${
              originFilter === 'all' && protoFilter === 'all'
                ? 'bg-app-accent text-white font-medium'
                : 'bg-app-elevated text-app-muted hover:bg-app-hover hover:text-app-text'
            }`}
          >
            全部来源 {pool.length}
          </button>

          {origins.map(([originName, count]) => {
            const active = originFilter === originName;
            return (
              <button
                key={originName}
                type="button"
                onClick={() => setOriginFilter(active ? 'all' : originName)}
                className={`h-6 px-2 rounded text-xs whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-app-accent text-white font-medium'
                    : 'bg-app-elevated text-app-muted hover:bg-app-hover hover:text-app-text'
                }`}
              >
                {originName} {count}
              </button>
            );
          })}

          {protocols.length > 0 && <span className="w-px h-3.5 bg-app-border mx-0.5 shrink-0" />}

          {protocols.map(([proto, count]) => {
            const active = protoFilter === proto;
            return (
              <button
                key={proto}
                type="button"
                onClick={() => setProtoFilter(active ? 'all' : proto)}
                className={`h-6 px-2 rounded text-[11px] font-mono whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-app-accentSoft text-app-accent border border-app-accent/40 font-medium'
                    : 'bg-app-elevated text-app-muted hover:bg-app-hover hover:text-app-text'
                }`}
              >
                {formatProtocolLabel(proto)} {count}
              </button>
            );
          })}
        </div>

        {/* Right Actions */}
        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={testingPool || filteredEntries.length === 0}
            onClick={() => {
              const targets =
                selectedKeys.size > 0
                  ? filteredEntries.filter((e) => selectedKeys.has(e.key))
                  : filteredEntries;
              void onTestPoolNodes(targets);
            }}
            className="h-7 px-2.5 rounded border border-app-border bg-app-elevated hover:bg-app-hover text-xs text-app-text inline-flex items-center gap-1 disabled:opacity-50"
          >
            <Zap className={`w-3.5 h-3.5 ${testingPool ? 'text-amber-500 animate-pulse' : 'text-emerald-500'}`} />
            测速
          </button>

          <button
            type="button"
            onClick={() => setSortByLatency((v) => !v)}
            className={`h-7 px-2.5 rounded border text-xs inline-flex items-center gap-1 transition-colors ${
              sortByLatency
                ? 'border-app-accent bg-app-accentSoft text-app-accent font-medium'
                : 'border-app-border bg-app-elevated hover:bg-app-hover text-app-muted hover:text-app-text'
            }`}
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
            按延迟排序
          </button>
        </div>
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
                setSelectedKeys((prev) => {
                  const next = new Set(prev);
                  filteredEntries.forEach((e) => next.delete(e.key));
                  return next;
                });
              } else {
                setSelectedKeys((prev) => {
                  const next = new Set(prev);
                  filteredEntries.forEach((e) => next.add(e.key));
                  return next;
                });
              }
            }}
            className="w-3.5 h-3.5 rounded border-app-borderStrong accent-blue-600 cursor-pointer"
          />
        </div>
        <div className="flex-1 min-w-[160px] pr-2">名称</div>
        <div className="w-28 shrink-0 pr-2">来源</div>
        <div className="w-16 shrink-0">协议</div>
        <div className="w-48 shrink-0 pr-2">地址</div>
        <div className="w-32 shrink-0 pr-2">中转</div>
        <div className="w-20 shrink-0 text-right pr-1">延迟</div>
      </div>

      {/* Windowed 32px Table Body */}
      <div
        ref={scrollRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className={`flex-1 overflow-y-auto ${selectedKeys.size > 0 ? 'pb-16' : ''}`}
      >
        {filteredEntries.length === 0 ? (
          <div className="h-40 flex items-center justify-center text-xs text-app-faint">
            节点池为空
          </div>
        ) : (
          <div>
            {topPad > 0 && <div style={{ height: topPad }} />}
            <div className="divide-y divide-app-border/60">
              {visibleSlice.map((entry, localIdx) => {
                const idx = startIdx + localIdx;
                const { node } = entry;
                const isSelected = selectedKeys.has(entry.key);
                const lat = resolvePoolLatency(poolLatencies, entry);

                let latText = '测速';
                let latClass = 'text-app-faint opacity-0 group-hover:opacity-100';
                if (lat?.testing) {
                  latText = '...';
                  latClass = 'text-app-accent animate-pulse';
                } else if (typeof lat?.latencyMs === 'number') {
                  latText = `${lat.latencyMs}ms`;
                  if (lat.latencyMs < 150) {
                    latClass = 'text-emerald-600 dark:text-emerald-400 font-medium';
                  } else if (lat.latencyMs < 400) {
                    latClass = 'text-amber-600 dark:text-amber-400 font-medium';
                  } else {
                    latClass = 'text-rose-600 dark:text-rose-400 font-medium';
                  }
                } else if (lat?.error || lat?.latencyMs === null) {
                  latText = '超时';
                  latClass = 'text-rose-500 dark:text-rose-400';
                }

                return (
                  <div
                    key={entry.key}
                    onClick={(e) => handleToggleKey(entry.key, idx, e.shiftKey)}
                    className={`group h-8 px-2 flex items-center text-xs cursor-pointer transition-colors ${
                      isSelected ? 'bg-app-active' : 'hover:bg-app-hover/70'
                    }`}
                  >
                    <div className="w-7 flex items-center justify-center shrink-0">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {}}
                        className="w-3.5 h-3.5 rounded border-app-borderStrong accent-blue-600 pointer-events-none"
                      />
                    </div>

                    <div className="flex-1 min-w-[160px] pr-2 truncate font-medium text-app-text">
                      {node.name}
                    </div>

                    <div className="w-28 shrink-0 pr-2">
                      <span className="inline-block max-w-full truncate px-1.5 py-0.5 rounded bg-app-elevated border border-app-border text-[11px] text-app-muted">
                        {entry.originProfileName}
                      </span>
                    </div>

                    <div className="w-16 shrink-0">
                      <span
                        className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-mono leading-none ${getProtocolBadgeStyle(
                          node.type,
                        )}`}
                      >
                        {formatProtocolLabel(node.type)}
                      </span>
                    </div>

                    <div
                      className="w-48 shrink-0 pr-2 font-mono text-[11px] text-app-muted truncate tabular-nums"
                      title={formatHostPort(node.server, node.port)}
                    >
                      {formatHostPort(node.server, node.port)}
                    </div>

                    <div className="w-32 shrink-0 pr-2 truncate text-[11px]">
                      {node.dialerProxy ? (
                        <span className="text-emerald-600 dark:text-emerald-400">
                          ⛓ {node.dialerProxy}
                        </span>
                      ) : (
                        <span className="text-app-faint">直连</span>
                      )}
                    </div>

                    <div className="w-20 shrink-0 text-right pr-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void onTestPoolNodes([entry]);
                        }}
                        className={`font-mono text-[11px] tabular-nums hover:underline ${latClass}`}
                      >
                        {latText}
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

      {/* Bottom Floating Action Bar when selected */}
      {selectedKeys.size > 0 && (
        <div className="absolute bottom-3 left-3 right-3 z-30 px-3 py-2 rounded-lg border border-app-borderStrong bg-app-panel/95 backdrop-blur shadow-xl flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-app-accent tabular-nums shrink-0">
            已选 {selectedKeys.size}
          </span>

          <select
            value={targetProfileId}
            onChange={(e) => setTargetProfileId(e.target.value)}
            className="h-7 px-2 rounded bg-app-elevated border border-app-border text-xs text-app-text focus:outline-none focus:border-app-accent shrink-0"
          >
            {snapshot.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          {targetProfile && targetProfile.proxyGroups.length > 0 && (
            <div className="flex items-center gap-1 overflow-x-auto max-w-md py-0.5">
              {targetProfile.proxyGroups.map((g) => {
                const active = selectedGroups.has(g.name);
                return (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() =>
                      setSelectedGroups((prev) => {
                        const next = new Set(prev);
                        if (next.has(g.name)) next.delete(g.name);
                        else next.add(g.name);
                        return next;
                      })
                    }
                    className={`h-6 px-2 rounded text-xs border whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-app-accentSoft border-app-accent text-app-accent font-medium'
                        : 'bg-app-elevated border-app-border text-app-muted hover:text-app-text'
                    }`}
                  >
                    + {g.name}
                  </button>
                );
              })}
            </div>
          )}

          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setSelectedKeys(new Set())}
              className="h-7 px-2 rounded border border-app-border bg-app-elevated hover:bg-app-hover text-xs text-app-muted"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!targetProfileId || addingBusy}
              onClick={() => void handleAddSelected()}
              className="h-7 px-3 rounded bg-app-accent hover:opacity-90 text-white text-xs font-medium inline-flex items-center gap-1 disabled:opacity-50 tabular-nums"
            >
              <Plus className="w-3.5 h-3.5" />
              加入配置 ({selectedKeys.size})
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default GlobalPoolView;
