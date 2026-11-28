import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  Search,
  Zap,
  ArrowUpDown,
  Plus,
  X,
  Check,
  ChevronRight,
  Trash2,
  Copy,
  Link2,
  Globe,
  RefreshCw,
} from 'lucide-react';
import type {
  NodesTableViewProps,
  SplitProfile,
  ProxyNode,
  LatencyState,
} from '../../types';

function isIpAddress(host: string): boolean {
  const clean = host.trim().replace(/^\[|\]$/g, '');
  if (!clean) return false;
  if (clean.includes(':')) return true; // IPv6
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean);
  if (!ipv4) return false;
  return [ipv4[1], ipv4[2], ipv4[3], ipv4[4]].every((n) => Number(n) <= 255);
}

function formatHostPort(server: string, port: number): string {
  const clean = server.trim();
  if (clean.includes(':') && !clean.startsWith('[')) {
    return `[${clean}]:${port}`;
  }
  return `${clean}:${port}`;
}

function formatYamlScalar(val: string, isName = false): string {
  const trimmed = val.trim();
  if (!trimmed) return '""';
  const first = trimmed[0];
  const specialChars = isName
    ? ['[', '{', '@', '`', '*', '&', '!', '%', '|', '>', '?', '-', ':', '#', ',', '"', "'"]
    : ['@', '`', '*', '&', '%', '[', '{', '"', "'"];
  const needsQuote =
    specialChars.includes(first) ||
    trimmed.includes(': ') ||
    trimmed.includes(' #') ||
    /^(true|false|null|~|\d+(\.\d+)?)$/i.test(trimmed);
  if (needsQuote) {
    const escaped = trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return trimmed;
}

function syncNodeRawYaml(node: ProxyNode): ProxyNode {
  const cleanName = node.name.trim();
  const cleanServer = node.server.trim();
  const safeDialer =
    node.dialerProxy && node.dialerProxy.trim() && node.dialerProxy.trim() !== cleanName
      ? node.dialerProxy.trim()
      : null;

  const raw = (node.rawYaml || '').trim();
  if (!raw || raw.startsWith('{')) {
    const lines = [
      `name: ${formatYamlScalar(cleanName, true)}`,
      `type: ${node.type}`,
      `server: ${formatYamlScalar(cleanServer)}`,
      `port: ${node.port}`,
      `udp: ${node.udp}`,
    ];
    if (safeDialer) {
      lines.push(`dialer-proxy: ${formatYamlScalar(safeDialer, true)}`);
    }
    return {
      ...node,
      name: cleanName,
      server: cleanServer,
      dialerProxy: safeDialer,
      rawYaml: lines.join('\n'),
    };
  }

  const lines = raw.split(/\r?\n/);
  const updatedLines: string[] = [];
  let seenName = false;
  let seenServer = false;
  let seenPort = false;
  let seenUdp = false;

  for (const line of lines) {
    const isTopLevel = line.length > 0 && line[0] !== ' ' && line[0] !== '\t';
    if (isTopLevel) {
      if (/^name\s*:/.test(line)) {
        updatedLines.push(`name: ${formatYamlScalar(cleanName, true)}`);
        seenName = true;
        continue;
      }
      if (/^server\s*:/.test(line)) {
        updatedLines.push(`server: ${formatYamlScalar(cleanServer)}`);
        seenServer = true;
        continue;
      }
      if (/^port\s*:/.test(line)) {
        updatedLines.push(`port: ${node.port}`);
        seenPort = true;
        continue;
      }
      if (/^udp\s*:/.test(line)) {
        updatedLines.push(`udp: ${node.udp}`);
        seenUdp = true;
        continue;
      }
      if (/^dialer-proxy\s*:/.test(line)) {
        continue;
      }
    }
    updatedLines.push(line);
  }

  if (!seenName) updatedLines.unshift(`name: ${formatYamlScalar(cleanName, true)}`);
  if (!seenServer) updatedLines.push(`server: ${formatYamlScalar(cleanServer)}`);
  if (!seenPort) updatedLines.push(`port: ${node.port}`);
  if (!seenUdp) updatedLines.push(`udp: ${node.udp}`);
  if (safeDialer) {
    updatedLines.push(`dialer-proxy: ${formatYamlScalar(safeDialer, true)}`);
  }

  return {
    ...node,
    name: cleanName,
    server: cleanServer,
    dialerProxy: safeDialer,
    rawYaml: updatedLines.join('\n'),
  };
}

function syncGroupProxiesRawYaml(rawYaml: string, proxies: string[]): string {
  const cleanProxies = proxies.length > 0 ? proxies : ['DIRECT'];
  if (!rawYaml.trim()) return '';
  const lines = rawYaml.split(/\r?\n/);
  const out: string[] = [];
  let skippingProxiesList = false;
  let inserted = false;

  for (const line of lines) {
    const isTopLevel = line.length > 0 && line[0] !== ' ' && line[0] !== '\t' && !line.startsWith('-');
    if (skippingProxiesList) {
      if (isTopLevel) {
        skippingProxiesList = false;
      } else {
        continue;
      }
    }
    if (isTopLevel && /^proxies\s*:/.test(line)) {
      out.push('proxies:');
      for (const p of cleanProxies) {
        out.push(`  - ${formatYamlScalar(p, true)}`);
      }
      inserted = true;
      skippingProxiesList = !line.includes('[');
      continue;
    }
    out.push(line);
  }
  if (!inserted) {
    out.push('proxies:');
    for (const p of cleanProxies) {
      out.push(`  - ${formatYamlScalar(p, true)}`);
    }
  }
  return out.join('\n');
}

function ensureUniqueName(candidateName: string, existingNames: Set<string>): string {
  const base = candidateName.trim() || '节点';
  if (!existingNames.has(base)) return base;
  let idx = 2;
  let next = `${base} (${idx})`;
  while (existingNames.has(next)) {
    idx += 1;
    next = `${base} (${idx})`;
  }
  return next;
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

function formatProtocolLabel(type: string): string {
  const t = type.toLowerCase();
  if (t === 'hysteria2') return 'HY2';
  if (t === 'shadowsocks') return 'SS';
  if (t === 'wireguard') return 'WG';
  return type.toUpperCase();
}

function resolveLatency(
  latencies: Record<string, LatencyState>,
  node: ProxyNode,
): LatencyState | undefined {
  return latencies[node.id] ?? latencies[node.name];
}

interface ContextMenuState {
  x: number;
  y: number;
  targetIds: string[];
  submenu: 'none' | 'relay' | 'group' | 'copy';
}

interface RelayPickerState {
  nodeId: string;
  top: number;
  left: number;
}

export function NodesTableView({
  snapshot,
  latencies,
  testingLatency,
  onSaveProfile,
  onTestNodes,
  onResolveDomain,
  onConvertDomainToIp,
  onTransferNodes,
  onParseRawYaml,
  onNotify,
}: NodesTableViewProps) {
  const profile = snapshot.activeProfile;

  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState<string>('all'); // 'all' | 'relayed' | 'custom' | `sub:${id}`
  const [protoFilter, setProtoFilter] = useState<string>('all');
  const [sortByLatency, setSortByLatency] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const lastClickedIdxRef = useRef<number | null>(null);

  // Inline rename state
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Inline dialer-proxy cell picker
  const [relayPicker, setRelayPicker] = useState<RelayPickerState | null>(null);
  const [relaySearch, setRelaySearch] = useState('');

  // Context menu
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [ctxRelaySearch, setCtxRelaySearch] = useState('');

  // + 添加 non-modal popover
  const [addOpen, setAddOpen] = useState(false);
  const [addInput, setAddInput] = useState('');
  const [addTargetGroups, setAddTargetGroups] = useState<Set<string>>(new Set());
  const [addDialer, setAddDialer] = useState('');
  const [addingBusy, setAddingBusy] = useState(false);

  // Slide-over detail/YAML drawer
  const [drawerNodeId, setDrawerNodeId] = useState<string | null>(null);
  const [drawerName, setDrawerName] = useState('');
  const [drawerServer, setDrawerServer] = useState('');
  const [drawerPort, setDrawerPort] = useState('');
  const [drawerUdp, setDrawerUdp] = useState(true);
  const [drawerDialer, setDrawerDialer] = useState('');
  const [drawerYaml, setDrawerYaml] = useState('');
  const [resolvedIps, setResolvedIps] = useState<string[]>([]);
  const [resolvingIp, setResolvingIp] = useState(false);
  const [convertingIds, setConvertingIds] = useState<Set<string>>(new Set());

  // Drag & drop state
  const dragIdsRef = useRef<string[]>([]);
  const [altDropTargetId, setAltDropTargetId] = useState<string | null>(null);
  const [reorderTargetId, setReorderTargetId] = useState<string | null>(null);

  // Reset transient selection when profile switches
  const activeProfileId = profile?.meta.id ?? '';
  useEffect(() => {
    setSelectedIds(new Set());
    setSourceFilter('all');
    setProtoFilter('all');
    setDrawerNodeId(null);
    setRelayPicker(null);
    setCtxMenu(null);
    lastClickedIdxRef.current = null;
  }, [activeProfileId]);

  // Prune stale selectedIds when nodes change
  useEffect(() => {
    if (!profile) return;
    const valid = new Set(profile.proxies.map((n) => n.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (valid.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
    if (drawerNodeId && !valid.has(drawerNodeId)) {
      setDrawerNodeId(null);
    }
  }, [profile, drawerNodeId]);

  const drawerNode = useMemo(
    () => profile?.proxies.find((n) => n.id === drawerNodeId) ?? null,
    [profile, drawerNodeId],
  );

  // Sync drawer drafts when drawerNode changes
  useEffect(() => {
    if (!drawerNode) return;
    setDrawerName(drawerNode.name);
    setDrawerServer(drawerNode.server);
    setDrawerPort(String(drawerNode.port));
    setDrawerUdp(drawerNode.udp);
    setDrawerDialer(drawerNode.dialerProxy ?? '');
    setDrawerYaml(drawerNode.rawYaml);
    setResolvedIps([]);
  }, [drawerNode]);

  // Close floating menus on outside click / Escape
  useEffect(() => {
    const handleGlobalClick = () => {
      setCtxMenu(null);
      setRelayPicker(null);
    };
    window.addEventListener('click', handleGlobalClick);
    return () => window.removeEventListener('click', handleGlobalClick);
  }, []);

  const protocols = useMemo(() => {
    if (!profile) return [];
    const counts = new Map<string, number>();
    for (const n of profile.proxies) {
      const key = n.type.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [profile]);

  const relayedCount = useMemo(
    () => profile?.proxies.filter((n) => Boolean(n.dialerProxy?.trim())).length ?? 0,
    [profile],
  );

  const customCount = useMemo(
    () => profile?.proxies.filter((n) => n.source === 'CUSTOM').length ?? 0,
    [profile],
  );

  const filteredNodes = useMemo(() => {
    if (!profile) return [];
    const q = search.trim().toLowerCase();
    const list = profile.proxies.filter((n) => {
      if (sourceFilter === 'relayed' && !n.dialerProxy?.trim()) return false;
      if (sourceFilter === 'custom' && n.source !== 'CUSTOM') return false;
      if (sourceFilter.startsWith('sub:')) {
        const subId = sourceFilter.slice(4);
        if (n.subscriptionId !== subId) return false;
      }
      if (protoFilter !== 'all' && n.type.toLowerCase() !== protoFilter) return false;
      if (q) {
        const hay = `${n.name} ${n.server}:${n.port} ${n.type} ${n.dialerProxy ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!sortByLatency) return list;
    return [...list].sort((a, b) => {
      const la = resolveLatency(latencies, a)?.latencyMs;
      const lb = resolveLatency(latencies, b)?.latencyMs;
      const va = typeof la === 'number' && la >= 0 ? la : Number.MAX_SAFE_INTEGER;
      const vb = typeof lb === 'number' && lb >= 0 ? lb : Number.MAX_SAFE_INTEGER;
      return va - vb;
    });
  }, [profile, search, sourceFilter, protoFilter, sortByLatency, latencies]);

  const enabledGroups = useMemo(
    () => profile?.proxyGroups.filter((g) => g.enabled) ?? [],
    [profile],
  );

  const otherProfiles = useMemo(
    () => snapshot.profiles.filter((p) => p.id !== profile?.meta.id),
    [snapshot.profiles, profile?.meta.id],
  );

  // Apply dialer-proxy to target node IDs
  const applyDialerToIds = useCallback(
    async (ids: string[], entryName: string | null) => {
      if (!profile || ids.length === 0) return;
      const idSet = new Set(ids);
      const cleanEntry = entryName?.trim() || null;
      const updatedProxies = profile.proxies.map((n) => {
        if (!idSet.has(n.id)) return n;
        const safe = cleanEntry && cleanEntry !== n.name ? cleanEntry : null;
        return syncNodeRawYaml({ ...n, dialerProxy: safe });
      });
      await onSaveProfile(
        { ...profile, proxies: updatedProxies },
        cleanEntry ? `绑定中转 ${cleanEntry}` : '清除中转',
      );
      setRelayPicker(null);
      setCtxMenu(null);
    },
    [profile, onSaveProfile],
  );

  // Batch delete node IDs
  const deleteNodeIds = useCallback(
    async (ids: string[]) => {
      if (!profile || ids.length === 0) return;
      const idSet = new Set(ids);
      const removedNames = new Set(
        profile.proxies.filter((n) => idSet.has(n.id)).map((n) => n.name),
      );
      const remainingProxies = profile.proxies
        .filter((n) => !idSet.has(n.id))
        .map((n) =>
          n.dialerProxy && removedNames.has(n.dialerProxy)
            ? syncNodeRawYaml({ ...n, dialerProxy: null })
            : n,
        );
      const updatedGroups = profile.proxyGroups.map((g) => {
        if (!g.proxies.some((p) => removedNames.has(p))) return g;
        const nextMembers = g.proxies.filter((p) => !removedNames.has(p));
        const safeMembers = nextMembers.length > 0 ? nextMembers : ['DIRECT'];
        return {
          ...g,
          proxies: safeMembers,
          rawYaml: syncGroupProxiesRawYaml(g.rawYaml, safeMembers),
        };
      });
      setSelectedIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.delete(id));
        return next;
      });
      setCtxMenu(null);
      await onSaveProfile(
        { ...profile, proxies: remainingProxies, proxyGroups: updatedGroups },
        `删除 ${ids.length} 个节点`,
      );
      onNotify(`已删除 ${ids.length} 个节点`);
    },
    [profile, onSaveProfile, onNotify],
  );

  // Add selected nodes into a proxy group
  const addNodesToGroup = useCallback(
    async (ids: string[], groupName: string) => {
      if (!profile || ids.length === 0) return;
      const idSet = new Set(ids);
      const namesToAdd = profile.proxies.filter((n) => idSet.has(n.id)).map((n) => n.name);
      if (namesToAdd.length === 0) return;

      const updatedGroups = profile.proxyGroups.map((g) => {
        if (g.name !== groupName) return g;
        const existingSet = new Set(g.proxies);
        const appended = namesToAdd.filter((nm) => !existingSet.has(nm));
        if (appended.length === 0) return g;
        const merged = [...g.proxies, ...appended];
        return {
          ...g,
          proxies: merged,
          rawYaml: syncGroupProxiesRawYaml(g.rawYaml, merged),
        };
      });
      setCtxMenu(null);
      await onSaveProfile({ ...profile, proxyGroups: updatedGroups }, `加入策略组 ${groupName}`);
      onNotify(`已加入 ${groupName}`);
    },
    [profile, onSaveProfile, onNotify],
  );

  // Keyboard shortcuts: Ctrl+A, Delete, Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const inInput = tag === 'input' || tag === 'textarea' || tag === 'select';
      if (e.key === 'Escape') {
        if (ctxMenu || relayPicker) {
          setCtxMenu(null);
          setRelayPicker(null);
          return;
        }
        if (addOpen && !inInput) {
          setAddOpen(false);
          return;
        }
        if (!inInput && drawerNodeId) {
          setDrawerNodeId(null);
          return;
        }
        if (!inInput && selectedIds.size > 0) {
          setSelectedIds(new Set());
        }
        return;
      }
      if (inInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        if (filteredNodes.length > 0) {
          e.preventDefault();
          setSelectedIds(new Set(filteredNodes.map((n) => n.id)));
        }
      } else if (e.key === 'Delete' && selectedIds.size > 0) {
        e.preventDefault();
        void deleteNodeIds(Array.from(selectedIds));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filteredNodes, selectedIds, ctxMenu, relayPicker, addOpen, drawerNodeId, deleteNodeIds]);

  const handleToggleSelect = (nodeId: string, index: number, shiftKey: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedIdxRef.current !== null) {
        const start = Math.min(lastClickedIdxRef.current, index);
        const end = Math.max(lastClickedIdxRef.current, index);
        const shouldSelect = !prev.has(nodeId);
        for (let i = start; i <= end; i += 1) {
          const item = filteredNodes[i];
          if (item) {
            if (shouldSelect) next.add(item.id);
            else next.delete(item.id);
          }
        }
      } else if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      lastClickedIdxRef.current = index;
      return next;
    });
  };

  const commitInlineRename = async (node: ProxyNode) => {
    setRenamingId(null);
    if (!profile) return;
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === node.name) return;

    const otherNames = new Set(
      profile.proxies.filter((n) => n.id !== node.id).map((n) => n.name),
    );
    const uniqueName = ensureUniqueName(trimmed, otherNames);
    const oldName = node.name;

    const updatedProxies = profile.proxies.map((n) => {
      if (n.id === node.id) {
        return syncNodeRawYaml({ ...n, name: uniqueName });
      }
      if (n.dialerProxy === oldName) {
        return syncNodeRawYaml({ ...n, dialerProxy: uniqueName });
      }
      return n;
    });

    const updatedGroups = profile.proxyGroups.map((g) => {
      if (!g.proxies.includes(oldName)) return g;
      const nextMembers = g.proxies.map((p) => (p === oldName ? uniqueName : p));
      return {
        ...g,
        proxies: nextMembers,
        rawYaml: syncGroupProxiesRawYaml(g.rawYaml, nextMembers),
      };
    });

    await onSaveProfile(
      { ...profile, proxies: updatedProxies, proxyGroups: updatedGroups },
      `重命名 ${uniqueName}`,
    );
  };

  const handleConvertNodesIp = async (ids: string[], chosenIp?: string) => {
    if (!profile || ids.length === 0) return;
    const domainIds = chosenIp
      ? ids
      : ids.filter((id) => {
          const n = profile.proxies.find((x) => x.id === id);
          return n && !isIpAddress(n.server);
        });
    if (domainIds.length === 0) {
      onNotify('无域名节点需转换');
      return;
    }
    setConvertingIds((prev) => {
      const next = new Set(prev);
      domainIds.forEach((id) => next.add(id));
      return next;
    });
    try {
      await onConvertDomainToIp(domainIds, chosenIp);
    } finally {
      setConvertingIds((prev) => {
        const next = new Set(prev);
        domainIds.forEach((id) => next.delete(id));
        return next;
      });
    }
  };

  const handleBatchConvertIp = () => {
    const sourceList =
      selectedIds.size > 0
        ? filteredNodes.filter((n) => selectedIds.has(n.id))
        : filteredNodes;
    const domainIds = sourceList.filter((n) => !isIpAddress(n.server)).map((n) => n.id);
    void handleConvertNodesIp(domainIds);
  };

  const handleAddSubmit = async () => {
    if (!profile || !addInput.trim() || addingBusy) return;
    setAddingBusy(true);
    try {
      const parsed = await onParseRawYaml(addInput);
      if (!parsed || parsed.length === 0) {
        onNotify('未解析到有效节点');
        return;
      }
      const existingNames = new Set(profile.proxies.map((n) => n.name));
      const dialerVal = addDialer.trim() || null;
      const prepared: ProxyNode[] = parsed.map((rawNode) => {
        const uniqueName = ensureUniqueName(rawNode.name, existingNames);
        existingNames.add(uniqueName);
        return syncNodeRawYaml({
          ...rawNode,
          name: uniqueName,
          source: 'CUSTOM',
          subscriptionId: null,
          dialerProxy: dialerVal && dialerVal !== uniqueName ? dialerVal : rawNode.dialerProxy ?? null,
        });
      });

      const newNames = prepared.map((n) => n.name);
      const updatedGroups = profile.proxyGroups.map((g) => {
        if (!addTargetGroups.has(g.name)) return g;
        const memberSet = new Set(g.proxies);
        const toAppend = newNames.filter((nm) => !memberSet.has(nm));
        if (toAppend.length === 0) return g;
        const merged = [...g.proxies, ...toAppend];
        return {
          ...g,
          proxies: merged,
          rawYaml: syncGroupProxiesRawYaml(g.rawYaml, merged),
        };
      });

      await onSaveProfile(
        {
          ...profile,
          proxies: [...profile.proxies, ...prepared],
          proxyGroups: updatedGroups,
        },
        `添加 ${prepared.length} 个节点`,
      );
      setAddInput('');
      setAddOpen(false);
      onNotify(`已添加 ${prepared.length} 个节点`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingBusy(false);
    }
  };

  const handleSaveDrawerFields = async () => {
    if (!profile || !drawerNode) return;
    const cleanName = drawerName.trim() || drawerNode.name;
    const cleanServer = drawerServer.trim() || drawerNode.server;
    const parsedPort = Number(drawerPort);
    const cleanPort =
      Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535
        ? parsedPort
        : drawerNode.port;

    const otherNames = new Set(
      profile.proxies.filter((n) => n.id !== drawerNode.id).map((n) => n.name),
    );
    const finalName =
      cleanName === drawerNode.name ? cleanName : ensureUniqueName(cleanName, otherNames);
    const oldName = drawerNode.name;

    // Check if user edited rawYaml directly vs basic fields
    let updatedNode: ProxyNode;
    if (drawerYaml.trim() !== drawerNode.rawYaml.trim()) {
      try {
        const reparsed = await onParseRawYaml(drawerYaml);
        if (!reparsed || reparsed.length === 0) {
          onNotify('YAML 格式有误');
          return;
        }
        const first = reparsed[0];
        const yamlName =
          first.name === oldName ? first.name : ensureUniqueName(first.name, otherNames);
        updatedNode = syncNodeRawYaml({
          ...drawerNode,
          ...first,
          id: drawerNode.id,
          name: yamlName,
          source: drawerNode.source,
          subscriptionId: drawerNode.subscriptionId,
          originProfileId: drawerNode.originProfileId,
          originProfileName: drawerNode.originProfileName,
        });
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err));
        return;
      }
    } else {
      updatedNode = syncNodeRawYaml({
        ...drawerNode,
        name: finalName,
        server: cleanServer,
        port: cleanPort,
        udp: drawerUdp,
        dialerProxy: drawerDialer.trim() || null,
      });
    }

    const newName = updatedNode.name;
    const updatedProxies = profile.proxies.map((n) => {
      if (n.id === drawerNode.id) return updatedNode;
      if (newName !== oldName && n.dialerProxy === oldName) {
        return syncNodeRawYaml({ ...n, dialerProxy: newName });
      }
      return n;
    });

    const updatedGroups =
      newName === oldName
        ? profile.proxyGroups
        : profile.proxyGroups.map((g) => {
            if (!g.proxies.includes(oldName)) return g;
            const nextMembers = g.proxies.map((p) => (p === oldName ? newName : p));
            return {
              ...g,
              proxies: nextMembers,
              rawYaml: syncGroupProxiesRawYaml(g.rawYaml, nextMembers),
            };
          });

    await onSaveProfile(
      { ...profile, proxies: updatedProxies, proxyGroups: updatedGroups },
      `编辑节点 ${newName}`,
    );
    onNotify('已保存');
  };

  const handleResolveDrawerDomain = async () => {
    if (!drawerNode || isIpAddress(drawerNode.server) || resolvingIp) return;
    setResolvingIp(true);
    try {
      const ips = await onResolveDomain(drawerNode.server);
      setResolvedIps(ips);
      if (ips.length === 0) onNotify('未解析到可用 IP');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setResolvingIp(false);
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
    filteredNodes.length > 0 && filteredNodes.every((n) => selectedIds.has(n.id));
  const someFilteredSelected =
    !allFilteredSelected && filteredNodes.some((n) => selectedIds.has(n.id));

  const relayPickerNode = relayPicker
    ? profile.proxies.find((n) => n.id === relayPicker.nodeId) ?? null
    : null;

  const relaySearchLower = relaySearch.trim().toLowerCase();
  const relayGroupCandidates = enabledGroups.filter(
    (g) => !relaySearchLower || g.name.toLowerCase().includes(relaySearchLower),
  );
  const relayNodeCandidates = profile.proxies.filter(
    (n) =>
      n.id !== relayPickerNode?.id &&
      (!relaySearchLower || n.name.toLowerCase().includes(relaySearchLower)),
  );

  const ctxRelayLower = ctxRelaySearch.trim().toLowerCase();
  const ctxRelayGroups = enabledGroups.filter(
    (g) => !ctxRelayLower || g.name.toLowerCase().includes(ctxRelayLower),
  );
  const ctxTargetSet = new Set(ctxMenu?.targetIds ?? []);
  const ctxRelayNodes = profile.proxies.filter(
    (n) =>
      !(ctxTargetSet.size === 1 && ctxTargetSet.has(n.id)) &&
      (!ctxRelayLower || n.name.toLowerCase().includes(ctxRelayLower)),
  );

  return (
    <div className="h-full flex flex-col bg-app-panel overflow-hidden relative select-none">
      {/* Compact High-Density Toolbar */}
      <div className="px-3 py-2 border-b border-app-border bg-app-panel flex flex-wrap items-center gap-2 shrink-0">
        {/* Search */}
        <div className="relative w-48">
          <Search className="w-3.5 h-3.5 text-app-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="筛选节点 / 地址..."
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

        {/* Source / Relay / Subscription Filter Pills */}
        <div className="flex items-center gap-1 overflow-x-auto max-w-full py-0.5">
          <button
            type="button"
            onClick={() => {
              setSourceFilter('all');
              setProtoFilter('all');
            }}
            className={`h-6 px-2 rounded text-xs whitespace-nowrap transition-colors ${
              sourceFilter === 'all' && protoFilter === 'all'
                ? 'bg-app-accent text-white font-medium'
                : 'bg-app-elevated text-app-muted hover:bg-app-hover hover:text-app-text'
            }`}
          >
            全部 {profile.proxies.length}
          </button>

          <button
            type="button"
            onClick={() => setSourceFilter(sourceFilter === 'relayed' ? 'all' : 'relayed')}
            className={`h-6 px-2 rounded text-xs whitespace-nowrap transition-colors ${
              sourceFilter === 'relayed'
                ? 'bg-app-accent text-white font-medium'
                : 'bg-app-elevated text-app-muted hover:bg-app-hover hover:text-app-text'
            }`}
          >
            已中转 {relayedCount}
          </button>

          <button
            type="button"
            onClick={() => setSourceFilter(sourceFilter === 'custom' ? 'all' : 'custom')}
            className={`h-6 px-2 rounded text-xs whitespace-nowrap transition-colors ${
              sourceFilter === 'custom'
                ? 'bg-app-accent text-white font-medium'
                : 'bg-app-elevated text-app-muted hover:bg-app-hover hover:text-app-text'
            }`}
          >
            自定义 {customCount}
          </button>

          {profile.nodeSubscriptions.map((sub) => {
            const key = `sub:${sub.id}`;
            const active = sourceFilter === key;
            return (
              <button
                key={sub.id}
                type="button"
                onClick={() => setSourceFilter(active ? 'all' : key)}
                className={`h-6 px-2 rounded text-xs whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-app-accent text-white font-medium'
                    : 'bg-app-elevated text-app-muted hover:bg-app-hover hover:text-app-text'
                }`}
              >
                {sub.name}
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
          {selectedIds.size > 0 && (
            <span className="inline-flex items-center gap-1 h-6 px-2 rounded bg-app-accentSoft text-app-accent text-xs font-medium tabular-nums">
              已选 {selectedIds.size}
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="hover:opacity-75"
                title="取消选择"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          <button
            type="button"
            disabled={testingLatency || filteredNodes.length === 0}
            onClick={() => {
              const targets =
                selectedIds.size > 0
                  ? filteredNodes.filter((n) => selectedIds.has(n.id))
                  : filteredNodes;
              void onTestNodes(targets);
            }}
            className="h-7 px-2.5 rounded border border-app-border bg-app-elevated hover:bg-app-hover text-xs text-app-text inline-flex items-center gap-1 disabled:opacity-50 transition-colors"
          >
            <Zap className={`w-3.5 h-3.5 ${testingLatency ? 'text-amber-500 animate-pulse' : 'text-emerald-500'}`} />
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

          <button
            type="button"
            disabled={convertingIds.size > 0 || filteredNodes.length === 0}
            onClick={handleBatchConvertIp}
            className="h-7 px-2.5 rounded border border-app-border bg-app-elevated hover:bg-app-hover text-xs text-app-text inline-flex items-center gap-1 disabled:opacity-50 transition-colors"
          >
            <Globe className={`w-3.5 h-3.5 ${convertingIds.size > 0 ? 'animate-spin text-app-accent' : 'text-app-muted'}`} />
            批量转IP
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setAddOpen((v) => !v);
            }}
            className={`h-7 px-2.5 rounded text-xs font-medium inline-flex items-center gap-1 transition-colors ${
              addOpen
                ? 'bg-app-accent text-white'
                : 'bg-app-accent hover:opacity-90 text-white'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            添加
          </button>
        </div>
      </div>

      {/* Inline Non-Modal "+ 添加" Drawer */}
      {addOpen && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="px-3 py-2.5 border-b border-app-border bg-app-elevated flex flex-col gap-2 shrink-0"
        >
          <textarea
            value={addInput}
            onChange={(e) => setAddInput(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleAddSubmit();
              }
            }}
            rows={4}
            spellCheck={false}
            placeholder={
              'vless://... / vmess://... / hy2://... / ss://...\n- name: 香港节点\n  type: vless\n  server: example.com\n  port: 443'
            }
            className="w-full p-2 rounded bg-app-panel border border-app-border font-mono text-xs text-app-text placeholder:text-app-faint/60 focus:outline-none focus:border-app-accent resize-y"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <select
                value={addDialer}
                onChange={(e) => setAddDialer(e.target.value)}
                className="h-6 px-2 rounded bg-app-panel border border-app-border text-xs text-app-text focus:outline-none focus:border-app-accent"
              >
                <option value="">中转: 直连</option>
                {enabledGroups.length > 0 && (
                  <optgroup label="策略组">
                    {enabledGroups.map((g) => (
                      <option key={`g-${g.id}`} value={g.name}>
                        {g.name}
                      </option>
                    ))}
                  </optgroup>
                )}
                {profile.proxies.length > 0 && (
                  <optgroup label="节点">
                    {profile.proxies.map((n) => (
                      <option key={`n-${n.id}`} value={n.name}>
                        {n.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>

              {profile.proxyGroups.map((g) => {
                const checked = addTargetGroups.has(g.name);
                return (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() =>
                      setAddTargetGroups((prev) => {
                        const next = new Set(prev);
                        if (next.has(g.name)) next.delete(g.name);
                        else next.add(g.name);
                        return next;
                      })
                    }
                    className={`h-6 px-2 rounded text-xs border transition-colors ${
                      checked
                        ? 'bg-app-accentSoft border-app-accent text-app-accent font-medium'
                        : 'bg-app-panel border-app-border text-app-muted hover:text-app-text'
                    }`}
                  >
                    + {g.name}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="h-7 px-2.5 rounded border border-app-border bg-app-panel hover:bg-app-hover text-xs text-app-muted"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!addInput.trim() || addingBusy}
                onClick={() => void handleAddSubmit()}
                className="h-7 px-3 rounded bg-app-accent hover:opacity-90 text-white text-xs font-medium disabled:opacity-50"
              >
                {addingBusy ? '解析中...' : '添加'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area: Table + Optional Right Slide-Over Drawer */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Table Container */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          {/* Sticky 28px Column Header */}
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
                      filteredNodes.forEach((n) => next.delete(n.id));
                      return next;
                    });
                  } else {
                    setSelectedIds((prev) => {
                      const next = new Set(prev);
                      filteredNodes.forEach((n) => next.add(n.id));
                      return next;
                    });
                  }
                }}
                className="w-3.5 h-3.5 rounded border-app-borderStrong accent-blue-600 cursor-pointer"
              />
            </div>
            <div className="flex-1 min-w-[160px] pr-2">名称</div>
            <div className="w-16 shrink-0">协议</div>
            <div className="w-48 shrink-0 pr-2">地址</div>
            <div className="w-40 shrink-0 pr-2">中转</div>
            <div className="w-20 shrink-0 text-right pr-1">延迟</div>
          </div>

          {/* 32px High-Density Rows */}
          <div className="flex-1 overflow-y-auto divide-y divide-app-border/60">
            {filteredNodes.length === 0 ? (
              <div className="h-36 flex items-center justify-center text-xs text-app-faint">
                无匹配节点
              </div>
            ) : (
              filteredNodes.map((node, idx) => {
                const isSelected = selectedIds.has(node.id);
                const isDrawerActive = drawerNodeId === node.id;
                const isDomain = !isIpAddress(node.server);
                const isConverting = convertingIds.has(node.id);
                const lat = resolveLatency(latencies, node);
                const isAltTarget = altDropTargetId === node.id;
                const isReorderTarget = reorderTargetId === node.id;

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
                    key={node.id}
                    draggable={renamingId !== node.id}
                    onDragStart={(e) => {
                      const ids = selectedIds.has(node.id)
                        ? Array.from(selectedIds)
                        : [node.id];
                      if (!selectedIds.has(node.id)) {
                        setSelectedIds(new Set([node.id]));
                        lastClickedIdxRef.current = idx;
                      }
                      dragIdsRef.current = ids;
                      e.dataTransfer.effectAllowed = 'copyMove';
                      e.dataTransfer.setData(
                        'application/configbox-nodes',
                        JSON.stringify(ids),
                      );
                      e.dataTransfer.setData('text/plain', JSON.stringify(ids));
                    }}
                    onDragEnd={() => {
                      dragIdsRef.current = [];
                      setAltDropTargetId(null);
                      setReorderTargetId(null);
                    }}
                    onDragOver={(e) => {
                      if (dragIdsRef.current.length === 0) return;
                      e.preventDefault();
                      if (e.altKey) {
                        e.dataTransfer.dropEffect = 'link';
                        setReorderTargetId(null);
                        setAltDropTargetId(node.id);
                      } else {
                        e.dataTransfer.dropEffect = 'move';
                        setAltDropTargetId(null);
                        setReorderTargetId(node.id);
                      }
                    }}
                    onDragLeave={() => {
                      if (altDropTargetId === node.id) setAltDropTargetId(null);
                      if (reorderTargetId === node.id) setReorderTargetId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      setAltDropTargetId(null);
                      setReorderTargetId(null);
                      let ids = dragIdsRef.current;
                      if (ids.length === 0) {
                        try {
                          const raw = e.dataTransfer.getData('application/configbox-nodes');
                          if (raw) ids = JSON.parse(raw);
                        } catch {
                          ids = [];
                        }
                      }
                      if (ids.length === 0) return;

                      if (e.altKey) {
                        // Alt+drop binds dialer-proxy
                        if (ids.length === 1 && ids[0] !== node.id) {
                          const draggedNode = profile.proxies.find((n) => n.id === ids[0]);
                          if (!draggedNode) return;
                          if (
                            selectedIds.size > 1 &&
                            selectedIds.has(node.id) &&
                            !selectedIds.has(draggedNode.id)
                          ) {
                            void applyDialerToIds(Array.from(selectedIds), draggedNode.name);
                          } else {
                            void applyDialerToIds([node.id], draggedNode.name);
                          }
                        } else if (ids.length > 1 && !ids.includes(node.id)) {
                          void applyDialerToIds(ids, node.name);
                        }
                        return;
                      }

                      // Standard drag row reorder when unfiltered
                      if (
                        sourceFilter === 'all' &&
                        protoFilter === 'all' &&
                        !search.trim() &&
                        !sortByLatency &&
                        !ids.includes(node.id)
                      ) {
                        const dragSet = new Set(ids);
                        const moving = profile.proxies.filter((n) => dragSet.has(n.id));
                        const rest = profile.proxies.filter((n) => !dragSet.has(n.id));
                        const insertAt = rest.findIndex((n) => n.id === node.id);
                        if (insertAt >= 0) {
                          const nextProxies = [
                            ...rest.slice(0, insertAt),
                            ...moving,
                            ...rest.slice(insertAt),
                          ];
                          void onSaveProfile({ ...profile, proxies: nextProxies }, '调整节点顺序');
                        }
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      let targets: string[];
                      if (selectedIds.has(node.id)) {
                        targets = Array.from(selectedIds);
                      } else {
                        targets = [node.id];
                        setSelectedIds(new Set([node.id]));
                        lastClickedIdxRef.current = idx;
                      }
                      const x = Math.min(e.clientX, window.innerWidth - 196);
                      const y = Math.min(e.clientY, window.innerHeight - 230);
                      setRelayPicker(null);
                      setCtxRelaySearch('');
                      setCtxMenu({ x, y, targetIds: targets, submenu: 'none' });
                    }}
                    className={`group h-8 px-2 flex items-center text-xs transition-colors ${
                      isAltTarget
                        ? 'bg-emerald-500/15 ring-1 ring-inset ring-emerald-500'
                        : isReorderTarget
                          ? 'border-t-2 border-t-app-accent bg-app-hover'
                          : isSelected
                            ? 'bg-app-active'
                            : isDrawerActive
                              ? 'bg-app-hover'
                              : 'hover:bg-app-hover/70'
                    }`}
                  >
                    {/* Checkbox */}
                    <div
                      className="w-7 flex items-center justify-center shrink-0 cursor-pointer"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleSelect(node.id, idx, e.shiftKey);
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {}}
                        className="w-3.5 h-3.5 rounded border-app-borderStrong accent-blue-600 pointer-events-none"
                      />
                    </div>

                    {/* Name (double-click inline rename, single-click right drawer) */}
                    <div className="flex-1 min-w-[160px] pr-2 flex items-center gap-1.5 overflow-hidden">
                      {renamingId === node.id ? (
                        <input
                          type="text"
                          autoFocus
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          onBlur={() => void commitInlineRename(node)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commitInlineRename(node);
                            } else if (e.key === 'Escape') {
                              setRenamingId(null);
                            }
                          }}
                          className="w-full h-6 px-1.5 rounded bg-app-panel border border-app-accent text-xs text-app-text focus:outline-none"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (e.shiftKey) {
                              handleToggleSelect(node.id, idx, true);
                              return;
                            }
                            setDrawerNodeId((prev) => (prev === node.id ? null : node.id));
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setDrawerNodeId(null);
                            setRenameDraft(node.name);
                            setRenamingId(node.id);
                          }}
                          className="truncate text-left text-app-text hover:text-app-accent font-medium transition-colors"
                          title={node.name}
                        >
                          {node.name}
                        </button>
                      )}
                      {node.source === 'CUSTOM' && renamingId !== node.id && (
                        <span className="px-1 py-0.2 rounded bg-app-elevated border border-app-border text-[10px] text-app-faint shrink-0">
                          自建
                        </span>
                      )}
                    </div>

                    {/* Protocol Badge */}
                    <div className="w-16 shrink-0">
                      <span
                        className={`inline-block px-1.5 py-0.5 rounded border text-[10px] font-mono leading-none ${getProtocolBadgeStyle(
                          node.type,
                        )}`}
                      >
                        {formatProtocolLabel(node.type)}
                      </span>
                    </div>

                    {/* Server:Port + Hover 转IP */}
                    <div className="w-48 shrink-0 pr-2 flex items-center gap-1 overflow-hidden">
                      <span
                        className="font-mono text-[11px] text-app-muted truncate tabular-nums"
                        title={formatHostPort(node.server, node.port)}
                      >
                        {formatHostPort(node.server, node.port)}
                      </span>
                      {isDomain && (
                        <button
                          type="button"
                          disabled={isConverting}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleConvertNodesIp([node.id]);
                          }}
                          className={`px-1.5 py-0.5 rounded text-[10px] border border-app-border bg-app-panel hover:border-app-accent hover:text-app-accent text-app-muted shrink-0 transition-opacity ${
                            isConverting ? 'opacity-100 text-app-accent' : 'opacity-0 group-hover:opacity-100'
                          }`}
                        >
                          {isConverting ? '...' : '转IP'}
                        </button>
                      )}
                    </div>

                    {/* Inline Searchable dialer-proxy Cell */}
                    <div className="w-40 shrink-0 pr-2 flex items-center">
                      {node.dialerProxy ? (
                        <div className="inline-flex items-center max-w-full h-5 pl-1.5 pr-1 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-[11px] gap-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              setCtxMenu(null);
                              setRelaySearch('');
                              setRelayPicker({
                                nodeId: node.id,
                                top: Math.min(rect.bottom + 4, window.innerHeight - 250),
                                left: Math.min(rect.left, window.innerWidth - 220),
                              });
                            }}
                            className="truncate hover:underline"
                            title={node.dialerProxy}
                          >
                            ⛓ {node.dialerProxy}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void applyDialerToIds([node.id], null);
                            }}
                            className="hover:text-rose-500 shrink-0"
                            title="清除中转"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const rect = e.currentTarget.getBoundingClientRect();
                            setCtxMenu(null);
                            setRelaySearch('');
                            setRelayPicker({
                              nodeId: node.id,
                              top: Math.min(rect.bottom + 4, window.innerHeight - 250),
                              left: Math.min(rect.left, window.innerWidth - 220),
                            });
                          }}
                          className="h-5 px-1.5 rounded text-[11px] text-app-faint hover:text-app-text hover:bg-app-elevated transition-colors"
                        >
                          直连
                        </button>
                      )}
                    </div>

                    {/* Latency Cell (Click to test single node) */}
                    <div className="w-20 shrink-0 text-right pr-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void onTestNodes([node]);
                        }}
                        className={`font-mono text-[11px] tabular-nums hover:underline ${latClass}`}
                      >
                        {latText}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Non-Modal Right Slide-Over Detail / YAML Drawer */}
        {drawerNode && (
          <div className="w-80 shrink-0 border-l border-app-border bg-app-panel flex flex-col overflow-hidden">
            <div className="h-9 px-3 border-b border-app-border bg-app-elevated flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={`px-1.5 py-0.5 rounded border text-[10px] font-mono shrink-0 ${getProtocolBadgeStyle(
                    drawerNode.type,
                  )}`}
                >
                  {formatProtocolLabel(drawerNode.type)}
                </span>
                <span className="text-xs font-semibold text-app-text truncate">
                  {drawerNode.name}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setDrawerNodeId(null)}
                className="p-1 rounded hover:bg-app-hover text-app-muted hover:text-app-text"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-2.5">
              <div className="grid grid-cols-1 gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-app-muted">名称</span>
                  <input
                    type="text"
                    value={drawerName}
                    onChange={(e) => setDrawerName(e.target.value)}
                    className="h-7 px-2 rounded bg-app-elevated border border-app-border text-xs text-app-text focus:outline-none focus:border-app-accent"
                  />
                </label>

                <div className="grid grid-cols-3 gap-1.5">
                  <label className="col-span-2 flex flex-col gap-1">
                    <span className="text-[11px] text-app-muted">地址</span>
                    <input
                      type="text"
                      value={drawerServer}
                      onChange={(e) => setDrawerServer(e.target.value)}
                      className="h-7 px-2 rounded bg-app-elevated border border-app-border font-mono text-xs text-app-text focus:outline-none focus:border-app-accent"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-app-muted">端口</span>
                    <input
                      type="number"
                      value={drawerPort}
                      onChange={(e) => setDrawerPort(e.target.value)}
                      className="h-7 px-2 rounded bg-app-elevated border border-app-border font-mono text-xs text-app-text focus:outline-none focus:border-app-accent"
                    />
                  </label>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <label className="flex-1 flex flex-col gap-1">
                    <span className="text-[11px] text-app-muted">中转</span>
                    <select
                      value={drawerDialer}
                      onChange={(e) => setDrawerDialer(e.target.value)}
                      className="h-7 px-2 rounded bg-app-elevated border border-app-border text-xs text-app-text focus:outline-none focus:border-app-accent"
                    >
                      <option value="">直连</option>
                      {enabledGroups.length > 0 && (
                        <optgroup label="策略组">
                          {enabledGroups.map((g) => (
                            <option key={g.id} value={g.name}>
                              {g.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <optgroup label="节点">
                        {profile.proxies
                          .filter((n) => n.id !== drawerNode.id)
                          .map((n) => (
                            <option key={n.id} value={n.name}>
                              {n.name}
                            </option>
                          ))}
                      </optgroup>
                    </select>
                  </label>

                  <label className="flex flex-col items-end gap-1 pt-0.5">
                    <span className="text-[11px] text-app-muted">UDP</span>
                    <button
                      type="button"
                      onClick={() => setDrawerUdp((v) => !v)}
                      className={`h-7 px-2.5 rounded border text-xs font-mono ${
                        drawerUdp
                          ? 'bg-app-accentSoft border-app-accent text-app-accent'
                          : 'bg-app-elevated border-app-border text-app-faint'
                      }`}
                    >
                      {drawerUdp ? 'ON' : 'OFF'}
                    </button>
                  </label>
                </div>
              </div>

              {/* Domain IP Candidates */}
              {!isIpAddress(drawerNode.server) && (
                <div className="p-2 rounded border border-app-border bg-app-elevated flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-app-muted">转IP</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={resolvingIp}
                        onClick={() => void handleResolveDrawerDomain()}
                        className="h-6 px-2 rounded border border-app-border bg-app-panel hover:bg-app-hover text-[11px] text-app-text inline-flex items-center gap-1"
                      >
                        <RefreshCw className={`w-3 h-3 ${resolvingIp ? 'animate-spin' : ''}`} />
                        解析
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleConvertNodesIp([drawerNode.id])}
                        className="h-6 px-2 rounded bg-app-accent text-white text-[11px]"
                      >
                        自动择优
                      </button>
                    </div>
                  </div>
                  {resolvedIps.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {resolvedIps.map((ip) => (
                        <button
                          key={ip}
                          type="button"
                          onClick={() => void handleConvertNodesIp([drawerNode.id], ip)}
                          className="px-1.5 py-0.5 rounded bg-app-panel border border-app-border hover:border-app-accent font-mono text-[11px] text-app-text hover:text-app-accent"
                        >
                          {ip}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Single-Node Raw YAML Editor */}
              <div className="flex-1 flex flex-col gap-1 min-h-[180px]">
                <span className="text-[11px] text-app-muted font-mono">YAML</span>
                <textarea
                  value={drawerYaml}
                  onChange={(e) => setDrawerYaml(e.target.value)}
                  spellCheck={false}
                  className="flex-1 w-full p-2 rounded bg-app-elevated border border-app-border font-mono text-[11px] leading-relaxed text-app-text focus:outline-none focus:border-app-accent resize-none"
                />
              </div>
            </div>

            <div className="p-2.5 border-t border-app-border bg-app-elevated flex items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void deleteNodeIds([drawerNode.id])}
                className="h-7 px-2.5 rounded border border-rose-500/30 text-rose-500 hover:bg-rose-500/10 text-xs inline-flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除
              </button>
              <button
                type="button"
                onClick={() => void handleSaveDrawerFields()}
                className="h-7 px-3.5 rounded bg-app-accent hover:opacity-90 text-white text-xs font-medium inline-flex items-center gap-1"
              >
                <Check className="w-3.5 h-3.5" />
                保存
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Floating Searchable Inline dialer-proxy Popover */}
      {relayPicker && relayPickerNode && (
        <div
          style={{ top: relayPicker.top, left: relayPicker.left }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-56 rounded-lg border border-app-borderStrong bg-app-panel shadow-xl flex flex-col overflow-hidden"
        >
          <div className="p-1.5 border-b border-app-border">
            <input
              type="text"
              autoFocus
              value={relaySearch}
              onChange={(e) => setRelaySearch(e.target.value)}
              placeholder="搜索策略组或节点..."
              className="w-full h-6 px-2 rounded bg-app-elevated border border-app-border text-xs text-app-text placeholder:text-app-faint focus:outline-none focus:border-app-accent"
            />
          </div>
          <div className="max-h-56 overflow-y-auto py-1 text-xs">
            <button
              type="button"
              onClick={() => void applyDialerToIds([relayPickerNode.id], null)}
              className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between hover:bg-app-hover ${
                !relayPickerNode.dialerProxy ? 'text-app-accent font-medium' : 'text-app-text'
              }`}
            >
              <span>直连</span>
              {!relayPickerNode.dialerProxy && <Check className="w-3.5 h-3.5" />}
            </button>

            {relayGroupCandidates.length > 0 && (
              <>
                <div className="px-2.5 pt-1.5 pb-0.5 text-[10px] text-app-faint">策略组</div>
                {relayGroupCandidates.map((g) => {
                  const active = relayPickerNode.dialerProxy === g.name;
                  return (
                    <button
                      key={`rg-${g.id}`}
                      type="button"
                      onClick={() => void applyDialerToIds([relayPickerNode.id], g.name)}
                      className={`w-full px-2.5 py-1 text-left flex items-center justify-between hover:bg-app-hover ${
                        active ? 'text-app-accent font-medium' : 'text-app-text'
                      }`}
                    >
                      <span className="truncate">{g.name}</span>
                      {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </>
            )}

            {relayNodeCandidates.length > 0 && (
              <>
                <div className="px-2.5 pt-1.5 pb-0.5 text-[10px] text-app-faint">节点</div>
                {relayNodeCandidates.map((n) => {
                  const active = relayPickerNode.dialerProxy === n.name;
                  return (
                    <button
                      key={`rn-${n.id}`}
                      type="button"
                      onClick={() => void applyDialerToIds([relayPickerNode.id], n.name)}
                      className={`w-full px-2.5 py-1 text-left flex items-center justify-between hover:bg-app-hover ${
                        active ? 'text-app-accent font-medium' : 'text-app-text'
                      }`}
                    >
                      <span className="truncate">{n.name}</span>
                      {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </>
            )}
          </div>
        </div>
      )}

      {/* Custom Right-Click Context Menu */}
      {ctxMenu && (
        <div
          style={{ top: ctxMenu.y, left: ctxMenu.x }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-44 py-1 rounded-lg border border-app-borderStrong bg-app-panel shadow-xl text-xs"
        >
          <button
            type="button"
            onMouseEnter={() => setCtxMenu((m) => (m ? { ...m, submenu: 'none' } : null))}
            onClick={() => {
              const idSet = new Set(ctxMenu.targetIds);
              const targets = profile.proxies.filter((n) => idSet.has(n.id));
              setCtxMenu(null);
              void onTestNodes(targets);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-app-hover text-app-text"
          >
            <Zap className="w-3.5 h-3.5 text-emerald-500" />
            <span>测速 ({ctxMenu.targetIds.length})</span>
          </button>

          {/* 绑定中转 ▸ */}
          <div
            className="relative"
            onMouseEnter={() => setCtxMenu((m) => (m ? { ...m, submenu: 'relay' } : null))}
          >
            <button
              type="button"
              onClick={() =>
                setCtxMenu((m) =>
                  m ? { ...m, submenu: m.submenu === 'relay' ? 'none' : 'relay' } : null,
                )
              }
              className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-app-hover text-app-text"
            >
              <span className="inline-flex items-center gap-2">
                <Link2 className="w-3.5 h-3.5 text-app-muted" />
                绑定中转
              </span>
              <ChevronRight className="w-3.5 h-3.5 text-app-faint" />
            </button>

            {ctxMenu.submenu === 'relay' && (
              <div
                className={`absolute top-0 ${
                  ctxMenu.x + 380 > window.innerWidth ? 'right-full mr-1' : 'left-full ml-1'
                } w-52 rounded-lg border border-app-borderStrong bg-app-panel shadow-xl flex flex-col overflow-hidden`}
              >
                <div className="p-1.5 border-b border-app-border">
                  <input
                    type="text"
                    value={ctxRelaySearch}
                    onChange={(e) => setCtxRelaySearch(e.target.value)}
                    placeholder="筛选中转..."
                    className="w-full h-6 px-2 rounded bg-app-elevated border border-app-border text-xs text-app-text focus:outline-none focus:border-app-accent"
                  />
                </div>
                <div className="max-h-56 overflow-y-auto py-1">
                  <button
                    type="button"
                    onClick={() => void applyDialerToIds(ctxMenu.targetIds, null)}
                    className="w-full px-2.5 py-1.5 text-left text-rose-500 hover:bg-app-hover"
                  >
                    清除中转
                  </button>
                  {ctxRelayGroups.length > 0 && (
                    <>
                      <div className="px-2.5 pt-1 pb-0.5 text-[10px] text-app-faint">策略组</div>
                      {ctxRelayGroups.map((g) => (
                        <button
                          key={g.id}
                          type="button"
                          onClick={() => void applyDialerToIds(ctxMenu.targetIds, g.name)}
                          className="w-full px-2.5 py-1 text-left truncate hover:bg-app-hover text-app-text"
                        >
                          {g.name}
                        </button>
                      ))}
                    </>
                  )}
                  {ctxRelayNodes.length > 0 && (
                    <>
                      <div className="px-2.5 pt-1 pb-0.5 text-[10px] text-app-faint">节点</div>
                      {ctxRelayNodes.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => void applyDialerToIds(ctxMenu.targetIds, n.name)}
                          className="w-full px-2.5 py-1 text-left truncate hover:bg-app-hover text-app-text"
                        >
                          {n.name}
                        </button>
                      ))}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 加入策略组 ▸ */}
          <div
            className="relative"
            onMouseEnter={() => setCtxMenu((m) => (m ? { ...m, submenu: 'group' } : null))}
          >
            <button
              type="button"
              onClick={() =>
                setCtxMenu((m) =>
                  m ? { ...m, submenu: m.submenu === 'group' ? 'none' : 'group' } : null,
                )
              }
              className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-app-hover text-app-text"
            >
              <span className="inline-flex items-center gap-2">
                <Plus className="w-3.5 h-3.5 text-app-muted" />
                加入策略组
              </span>
              <ChevronRight className="w-3.5 h-3.5 text-app-faint" />
            </button>

            {ctxMenu.submenu === 'group' && (
              <div
                className={`absolute top-0 ${
                  ctxMenu.x + 360 > window.innerWidth ? 'right-full mr-1' : 'left-full ml-1'
                } w-48 max-h-56 overflow-y-auto py-1 rounded-lg border border-app-borderStrong bg-app-panel shadow-xl`}
              >
                {profile.proxyGroups.length === 0 ? (
                  <div className="px-3 py-2 text-app-faint">无策略组</div>
                ) : (
                  profile.proxyGroups.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => void addNodesToGroup(ctxMenu.targetIds, g.name)}
                      className="w-full px-2.5 py-1.5 text-left truncate hover:bg-app-hover text-app-text"
                    >
                      {g.name}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          {/* 转IP */}
          <button
            type="button"
            onMouseEnter={() => setCtxMenu((m) => (m ? { ...m, submenu: 'none' } : null))}
            onClick={() => {
              const ids = ctxMenu.targetIds;
              setCtxMenu(null);
              void handleConvertNodesIp(ids);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-app-hover text-app-text"
          >
            <Globe className="w-3.5 h-3.5 text-app-muted" />
            <span>转IP</span>
          </button>

          {/* 复制到配置 ▸ */}
          <div
            className="relative"
            onMouseEnter={() => setCtxMenu((m) => (m ? { ...m, submenu: 'copy' } : null))}
          >
            <button
              type="button"
              onClick={() =>
                setCtxMenu((m) =>
                  m ? { ...m, submenu: m.submenu === 'copy' ? 'none' : 'copy' } : null,
                )
              }
              className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-app-hover text-app-text"
            >
              <span className="inline-flex items-center gap-2">
                <Copy className="w-3.5 h-3.5 text-app-muted" />
                复制到配置
              </span>
              <ChevronRight className="w-3.5 h-3.5 text-app-faint" />
            </button>

            {ctxMenu.submenu === 'copy' && (
              <div
                className={`absolute top-0 ${
                  ctxMenu.x + 360 > window.innerWidth ? 'right-full mr-1' : 'left-full ml-1'
                } w-48 max-h-56 overflow-y-auto py-1 rounded-lg border border-app-borderStrong bg-app-panel shadow-xl`}
              >
                {otherProfiles.length === 0 ? (
                  <div className="px-3 py-2 text-app-faint">无其他配置</div>
                ) : (
                  otherProfiles.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        const ids = ctxMenu.targetIds;
                        setCtxMenu(null);
                        void onTransferNodes(ids, p.id, false, []);
                      }}
                      className="w-full px-2.5 py-1.5 text-left truncate hover:bg-app-hover text-app-text"
                    >
                      {p.name}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="my-1 border-t border-app-border" />

          {/* 删除 */}
          <button
            type="button"
            onMouseEnter={() => setCtxMenu((m) => (m ? { ...m, submenu: 'none' } : null))}
            onClick={() => void deleteNodeIds(ctxMenu.targetIds)}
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

export default NodesTableView;
