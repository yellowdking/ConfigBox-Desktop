import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listenEvent as listen } from '../platform';
import { copyToClipboard } from '../utils/clipboard';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Copy,
  Edit3,
  Inbox,
  KeyRound,
  Laptop,
  Link2,
  Loader2,
  Plus,
  QrCode,
  RefreshCw,
  Send,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { api, formatError } from '../api';
import type {
  SyncFlowSession,
  SyncFlowStatus,
  SyncImportSummary,
  SyncInboxItem,
  SyncOverview,
  SyncPairedDevice,
  SyncTabProps,
} from '../types';
import { ModalShell } from './common/ModalShell';
import { QrCodeSvg } from './common/QrCodeSvg';

type SyncSubTab = 'send' | 'receive' | 'devices';

const RELAY_INIT_CMD =
  'docker run --rm -v synctool_data:/data -e SYNCTOOL_PUBLIC_HOST=1.2.3.4 bbplin/synctool:latest init';
const RELAY_RUN_CMD =
  'docker run -d --name synctool-relay --restart unless-stopped -p 54843:54843 -v synctool_data:/data -e SYNCTOOL_PUBLIC_HOST=1.2.3.4 bbplin/synctool:latest';
const RELAY_REPO_URL = 'https://github.com/yellowdking/synctool';

function formatRoomCode(code?: string): string {
  if (!code) return '';
  const clean = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (clean.length === 8) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return code;
}

function formatCodeOrUriInput(raw: string): string {
  const trimmed = raw.trim();
  if (/^synctool:\/\//i.test(trimmed)) {
    return trimmed.replace(/\s+/g, '');
  }
  const clean = raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
  if (clean.length > 4) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

function isReadySyncInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (/^synctool:\/\/(pair|oneshot)/i.test(trimmed)) {
    return trimmed.length > 18;
  }
  const clean = trimmed.replace(/[^A-Za-z0-9]/g, '');
  return clean.length === 8;
}

function useCountdownSec(expiresAt?: string): number {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!expiresAt) {
      setLeft(0);
      return;
    }
    const targetMs = Date.parse(expiresAt);
    if (!Number.isFinite(targetMs)) {
      setLeft(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((targetMs - Date.now()) / 1000));
      setLeft(rem);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  return left;
}

function fmtCountdown(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBundleCounts(item: {
  profileCount: number;
  bundleSchemaVersion?: number;
  nodeCount?: number;
  templateCount?: number;
  outputCount?: number;
}): string {
  if (
    item.bundleSchemaVersion === 2 ||
    (item.nodeCount ?? 0) > 0 ||
    (item.templateCount ?? 0) > 0
  ) {
    return `${item.nodeCount ?? 0} 节点 · ${item.templateCount ?? 0} 模板 · ${item.outputCount ?? item.profileCount} 订阅`;
  }
  return `${item.profileCount || 1} 套配置`;
}

export const SyncTab: React.FC<SyncTabProps> = ({
  snapshot,
  onSnapshotUpdated,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<SyncSubTab>('send');
  const [overview, setOverview] = useState<SyncOverview | null>(null);
  const [inboxItems, setInboxItems] = useState<SyncInboxItem[]>([]);
  const [loadingInbox, setLoadingInbox] = useState(false);

  // Relay bar state
  const [relayTabMode, setRelayTabMode] = useState<'default' | 'custom'>('default');
  const [customUriDraft, setCustomUriDraft] = useState('');
  const [savingRelay, setSavingRelay] = useState(false);
  const [testingRelay, setTestingRelay] = useState(false);
  const [pingResult, setPingResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [showSetupGuide, setShowSetupGuide] = useState(false);
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [showUnlockModal, setShowUnlockModal] = useState(false);
  const [unlockCodeDraft, setUnlockCodeDraft] = useState('');
  const [unlockingRelay, setUnlockingRelay] = useState(false);

  // Device label edit
  const [editingLabel, setEditingLabel] = useState(false);
  const [labelDraft, setLabelDraft] = useState('');
  const [savingLabel, setSavingLabel] = useState(false);

  // Send tab state
  const [syncScope, setSyncScope] = useState<'all' | 'active'>('all');
  const [sendMode, setSendMode] = useState<1 | 2>(1);
  const [includeRelay, setIncludeRelay] = useState(true);

  // Receive tab state
  const [receiveInput, setReceiveInput] = useState('');
  const [importMode, setImportMode] = useState<'merge' | 'overwrite'>('merge');
  const [applyingPreview, setApplyingPreview] = useState(false);
  const [lastSummary, setLastSummary] = useState<SyncImportSummary | null>(null);

  // Devices & pairing state
  const [showPairPanel, setShowPairPanel] = useState(false);
  const [pairPanelRole, setPairPanelRole] = useState<'create' | 'join'>('create');
  const [pairCreateMode, setPairCreateMode] = useState<1 | 2>(1);
  const [pairJoinInput, setPairJoinInput] = useState('');
  const [pushingDeviceId, setPushingDeviceId] = useState<string | null>(null);
  const [applyingInboxId, setApplyingInboxId] = useState<string | null>(null);
  const [dismissingInboxId, setDismissingInboxId] = useState<string | null>(null);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);

  // Shared active interactive flow session (oneshot / receive / pair / direct)
  const [activeSession, setActiveSession] = useState<SyncFlowSession | null>(null);
  const [flowStatus, setFlowStatus] = useState<SyncFlowStatus | null>(null);
  const [flowStarting, setFlowStarting] = useState(false);
  const [sasDraft, setSasDraft] = useState('');
  const [submittingSas, setSubmittingSas] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const activeSessionIdRef = useRef<string>('');
  const autoPickedTabRef = useRef(false);
  const defaultTapCountRef = useRef(0);
  const lastDefaultTapMsRef = useRef(0);
  const initialPingDoneRef = useRef(false);

  const runAutoPing = useCallback(async () => {
    setTestingRelay(true);
    try {
      const res = await api.syncPingRelay();
      if (mountedRef.current) {
        setPingResult({ ok: true, text: `已连通 ${res.latencyMs}ms` });
      }
    } catch (err) {
      if (mountedRef.current) {
        setPingResult({ ok: false, text: formatError(err) || '中继连接失败' });
      }
    } finally {
      if (mountedRef.current) {
        setTestingRelay(false);
      }
    }
  }, []);

  const copyText = useCallback(
    async (text: string, key: string, toastMsg: string) => {
      try {
        await copyToClipboard(text);
        setCopiedKey(key);
        onNotify(toastMsg);
        window.setTimeout(() => {
          if (mountedRef.current) {
            setCopiedKey((prev) => (prev === key ? null : prev));
          }
        }, 1600);
      } catch {
        onNotify('复制失败', true);
      }
    },
    [onNotify],
  );

  const refreshOverview = useCallback(async () => {
    try {
      const ov = await api.syncGetOverview();
      if (!mountedRef.current) return;
      setOverview(ov);
      setRelayTabMode(ov.relay.mode === 'custom' ? 'custom' : 'default');
      if (!editingLabel) {
        setLabelDraft(ov.localDeviceLabel);
      }
      if (!autoPickedTabRef.current) {
        autoPickedTabRef.current = true;
        if (ov.pairedDevices.length > 0) {
          setSubTab('devices');
        }
      }
      if (!initialPingDoneRef.current) {
        initialPingDoneRef.current = true;
        if (ov.relay.officialUnlocked || (ov.relay.mode === 'custom' && ov.relay.hasCustom)) {
          void runAutoPing();
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        onNotify(formatError(err), true);
      }
    }
  }, [editingLabel, onNotify, runAutoPing]);

  const refreshInbox = useCallback(async () => {
    setLoadingInbox(true);
    try {
      const items = await api.syncListInbox();
      if (mountedRef.current) {
        setInboxItems(items || []);
      }
    } catch {
      // Silent when offline on initial load
    } finally {
      if (mountedRef.current) {
        setLoadingInbox(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refreshOverview();
    void refreshInbox();
    void api.syncStartWatchInbox().catch(() => {});

    let unlistenFlow: (() => void) | null = null;
    let unlistenInbox: (() => void) | null = null;

    void listen<SyncFlowStatus>('sync:flow_status', (ev) => {
      if (!mountedRef.current) return;
      const st = ev.payload;
      if (st && st.sessionId === activeSessionIdRef.current) {
        setFlowStatus(st);
        if (st.state === 'completed' && st.purpose === 'pair') {
          void refreshOverview();
        }
      }
    }).then((fn) => {
      unlistenFlow = fn;
    });

    void listen('sync:inbox_updated', () => {
      if (mountedRef.current) {
        void refreshInbox();
      }
    }).then((fn) => {
      unlistenInbox = fn;
    });

    return () => {
      mountedRef.current = false;
      if (unlistenFlow) unlistenFlow();
      if (unlistenInbox) unlistenInbox();
      void api.syncStopWatchInbox().catch(() => {});
    };
  }, [refreshInbox, refreshOverview]);

  const handleStealthTap = () => {
    const now = Date.now();
    if (now - lastDefaultTapMsRef.current > 3000) {
      defaultTapCountRef.current = 1;
    } else {
      defaultTapCountRef.current += 1;
    }
    lastDefaultTapMsRef.current = now;
    if (defaultTapCountRef.current >= 7) {
      defaultTapCountRef.current = 0;
      setUnlockCodeDraft('');
      setShowUnlockModal(true);
    }
  };

  const handleSelectRelayTab = async (nextMode: 'default' | 'custom') => {
    const switchingTab = relayTabMode !== nextMode;
    setRelayTabMode(nextMode);
    if (switchingTab) {
      setPingResult(null);
    }
    if (nextMode === 'default' && overview?.relay.mode !== 'default') {
      setSavingRelay(true);
      try {
        const updated = await api.syncSetRelayMode('default');
        if (!mountedRef.current) return;
        setOverview((prev) => (prev ? { ...prev, relay: updated } : prev));
        setInboxItems([]);
        void refreshInbox();
        void runAutoPing();
        onNotify('已切换至内置中继');
      } catch (err) {
        if (mountedRef.current) onNotify(formatError(err), true);
      } finally {
        if (mountedRef.current) setSavingRelay(false);
      }
    } else if (nextMode === 'custom' && overview?.relay.hasCustom && overview.relay.mode !== 'custom') {
      setSavingRelay(true);
      try {
        const updated = await api.syncSetRelayMode('custom');
        if (!mountedRef.current) return;
        setOverview((prev) => (prev ? { ...prev, relay: updated } : prev));
        setInboxItems([]);
        void refreshInbox();
        void runAutoPing();
        onNotify('已切换至自定义中继');
      } catch {
        // Wait for user to paste a custom URI
      } finally {
        if (mountedRef.current) setSavingRelay(false);
      }
    }
  };

  const handleUnlockOfficialRelay = async () => {
    const clean = unlockCodeDraft.trim();
    if (!clean) {
      onNotify('请输入验证码', true);
      return;
    }
    setUnlockingRelay(true);
    try {
      const updated = await api.syncUnlockOfficialRelay(clean);
      if (!mountedRef.current) return;
      setShowUnlockModal(false);
      setUnlockCodeDraft('');
      setShowCustomForm(false);
      setRelayTabMode('default');
      setOverview((prev) => (prev ? { ...prev, relay: updated } : prev));
      setPingResult(null);
      void refreshInbox();
      void api.syncStartWatchInbox().catch(() => {});
      onNotify('已启用内置中继');
      void runAutoPing();
    } catch (err) {
      if (mountedRef.current) {
        onNotify(formatError(err) || '验证失败', true);
      }
    } finally {
      if (mountedRef.current) {
        setUnlockingRelay(false);
      }
    }
  };

  const handleSaveCustomRelay = async () => {
    const clean = customUriDraft.trim();
    if (!clean) {
      onNotify('请粘贴中继链接', true);
      return;
    }
    setSavingRelay(true);
    try {
      const updated = await api.syncSetRelayMode('custom', clean);
      if (!mountedRef.current) return;
      setCustomUriDraft('');
      setShowCustomForm(false);
      setPingResult(null);
      setOverview((prev) => (prev ? { ...prev, relay: updated } : prev));
      setInboxItems([]);
      void refreshInbox();
      void runAutoPing();
      onNotify('自定义中继已保存');
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setSavingRelay(false);
    }
  };

  const handleTestRelay = async () => {
    const draftTrimmed = customUriDraft.trim();
    const officialReady = Boolean(overview?.relay.officialUnlocked);
    const customSaved = Boolean(overview?.relay.hasCustom && overview?.relay.mode === 'custom');
    if (!draftTrimmed && !customSaved && (!officialReady || relayTabMode === 'custom')) {
      setPingResult({ ok: false, text: '未配置中继' });
      return;
    }
    setTestingRelay(true);
    try {
      const draft = draftTrimmed ? draftTrimmed : undefined;
      const res = await api.syncPingRelay(draft);
      if (!mountedRef.current) return;
      setPingResult({ ok: true, text: `已连通 ${res.latencyMs}ms` });
    } catch (err) {
      if (!mountedRef.current) return;
      setPingResult({ ok: false, text: formatError(err) || '连接失败' });
    } finally {
      if (mountedRef.current) setTestingRelay(false);
    }
  };

  const handleSaveDeviceLabel = async () => {
    const clean = labelDraft.trim();
    if (!clean) {
      onNotify('设备名称不能为空', true);
      return;
    }
    setSavingLabel(true);
    try {
      const saved = await api.syncSetDeviceLabel(clean);
      if (!mountedRef.current) return;
      setOverview((prev) => (prev ? { ...prev, localDeviceLabel: saved } : prev));
      setEditingLabel(false);
      onNotify('设备名称已保存');
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setSavingLabel(false);
    }
  };

  const resetActiveFlow = useCallback(async (cancelRemote = false) => {
    const sid = activeSessionIdRef.current;
    const prevPreviewId = flowStatus?.preview?.previewId;
    activeSessionIdRef.current = '';
    setActiveSession(null);
    setFlowStatus(null);
    setSasDraft('');
    if (cancelRemote && sid) {
      await api.syncCancelFlow(sid).catch(() => {});
    }
    if (cancelRemote && prevPreviewId) {
      await api.syncDiscardPreview(prevPreviewId).catch(() => {});
    }
  }, [flowStatus?.preview?.previewId]);

  const adoptFlowSession = (sess: SyncFlowSession) => {
    activeSessionIdRef.current = sess.sessionId;
    setActiveSession(sess);
    setSasDraft('');
    setFlowStatus({
      sessionId: sess.sessionId,
      purpose: sess.purpose,
      role: sess.role,
      mode: sess.mode,
      state: sess.state,
      pairUri: sess.pairUri,
      roomCode: sess.roomCode,
      expiresAt: sess.expiresAt,
    });
  };

  const handleStartOneshotSend = async () => {
    if (!overview?.relay.officialUnlocked && !overview?.relay.hasCustom) {
      setShowCustomForm(true);
      onNotify('请先配置中继', true);
      return;
    }
    setFlowStarting(true);
    try {
      await resetActiveFlow(true);
      const isCustom = overview?.relay.mode === 'custom';
      const sess = await api.syncStartOneshotSend(
        sendMode,
        isCustom ? includeRelay : false,
        syncScope,
      );
      if (!mountedRef.current) return;
      adoptFlowSession(sess);
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setFlowStarting(false);
    }
  };

  const handleStartReceive = async () => {
    if (!overview?.relay.officialUnlocked && !overview?.relay.hasCustom) {
      setShowCustomForm(true);
      onNotify('请先配置中继', true);
      return;
    }
    if (!isReadySyncInput(receiveInput)) {
      onNotify('请输入 8 位房间码或配对链接', true);
      return;
    }
    setFlowStarting(true);
    setLastSummary(null);
    try {
      await resetActiveFlow(true);
      const sess = await api.syncStartReceive(receiveInput.trim());
      if (!mountedRef.current) return;
      setReceiveInput('');
      adoptFlowSession(sess);
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setFlowStarting(false);
    }
  };

  const handleApplyPreview = async () => {
    const preview = flowStatus?.preview;
    if (!preview) return;
    setApplyingPreview(true);
    try {
      const res = await api.syncApplyPreview(preview.previewId, importMode);
      if (!mountedRef.current) return;
      onSnapshotUpdated(res.snapshot);
      setLastSummary(res.summary);
      await resetActiveFlow(false);
      onNotify(importMode === 'merge' ? '已合并配置' : '已覆盖配置');
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setApplyingPreview(false);
    }
  };

  const handleStartPairCreate = async () => {
    if (!overview?.relay.officialUnlocked && !overview?.relay.hasCustom) {
      setShowCustomForm(true);
      onNotify('请先配置中继', true);
      return;
    }
    setFlowStarting(true);
    try {
      await resetActiveFlow(true);
      const isCustom = overview?.relay.mode === 'custom';
      const sess = await api.syncStartPair(
        pairCreateMode,
        isCustom ? includeRelay : false,
      );
      if (!mountedRef.current) return;
      adoptFlowSession(sess);
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setFlowStarting(false);
    }
  };

  const handleStartPairJoin = async () => {
    if (!overview?.relay.officialUnlocked && !overview?.relay.hasCustom) {
      setShowCustomForm(true);
      onNotify('请先配置中继', true);
      return;
    }
    if (!isReadySyncInput(pairJoinInput)) {
      onNotify('请输入 8 位房间码或配对链接', true);
      return;
    }
    setFlowStarting(true);
    try {
      await resetActiveFlow(true);
      const sess = await api.syncAcceptPair(pairJoinInput.trim());
      if (!mountedRef.current) return;
      setPairJoinInput('');
      adoptFlowSession(sess);
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setFlowStarting(false);
    }
  };

  const handleSubmitSas = async () => {
    if (!activeSession || sasDraft.trim().length !== 6) {
      onNotify('请输入 6 位数字核验码', true);
      return;
    }
    setSubmittingSas(true);
    try {
      await api.syncSubmitSas(activeSession.sessionId, sasDraft.trim());
      if (mountedRef.current) setSasDraft('');
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setSubmittingSas(false);
    }
  };

  const handleConfirmSas = async (approved: boolean) => {
    if (!activeSession) return;
    setSubmittingSas(true);
    try {
      await api.syncConfirmSas(activeSession.sessionId, approved);
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setSubmittingSas(false);
    }
  };

  const handlePushToDevice = async (dev: SyncPairedDevice, delivery: 'auto' | 'pipe' = 'auto') => {
    if (!overview?.relay.officialUnlocked && !overview?.relay.hasCustom) {
      setShowCustomForm(true);
      onNotify('请先配置中继', true);
      return;
    }
    setPushingDeviceId(dev.deviceId);
    try {
      const res = await api.syncSendToDevice(dev.deviceId, delivery, syncScope);
      if (!mountedRef.current) return;
      if (res.status === 'sent_spool') {
        onNotify(`已推送至 ${dev.label}`);
      } else if (res.status === 'suggest_pipe') {
        const directRes = await api.syncSendToDevice(dev.deviceId, 'pipe', syncScope);
        if (!mountedRef.current) return;
        if (directRes.status === 'pipe_offer_ready' && directRes.sessionId) {
          adoptFlowSession({
            sessionId: directRes.sessionId,
            purpose: 'direct',
            role: 'initiator',
            mode: 0,
            state: 'waiting_peer',
            pairUri: directRes.pairUri,
            roomCode: directRes.roomCode,
            expiresAt: directRes.expiresAt,
          });
        }
      } else if (res.status === 'pipe_offer_ready' && res.sessionId) {
        adoptFlowSession({
          sessionId: res.sessionId,
          purpose: 'direct',
          role: 'initiator',
          mode: 0,
          state: 'waiting_peer',
          pairUri: res.pairUri,
          roomCode: res.roomCode,
          expiresAt: res.expiresAt,
        });
      }
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setPushingDeviceId(null);
    }
  };

  const handleApplyInbox = async (item: SyncInboxItem) => {
    setApplyingInboxId(item.itemId);
    try {
      const res = await api.syncApplyInboxItem(item.itemId, importMode);
      if (!mountedRef.current) return;
      onSnapshotUpdated(res.snapshot);
      setLastSummary(res.summary);
      await refreshInbox();
      onNotify(importMode === 'merge' ? '已合并配置' : '已覆盖配置');
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setApplyingInboxId(null);
    }
  };

  const handleDismissInbox = async (itemId: string) => {
    setDismissingInboxId(itemId);
    try {
      await api.syncDismissInboxItem(itemId);
      if (!mountedRef.current) return;
      await refreshInbox();
      onNotify('已删除');
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setDismissingInboxId(null);
    }
  };

  const handleRevokeDevice = async (dev: SyncPairedDevice) => {
    setRevokingDeviceId(dev.deviceId);
    try {
      await api.syncRevokeDevice(dev.deviceId);
      if (!mountedRef.current) return;
      await refreshOverview();
      onNotify(`已移除 ${dev.label}`);
    } catch (err) {
      if (mountedRef.current) onNotify(formatError(err), true);
    } finally {
      if (mountedRef.current) setRevokingDeviceId(null);
    }
  };

  const activeExpires = flowStatus?.expiresAt || activeSession?.expiresAt;
  const countdown = useCountdownSec(activeExpires);
  const currentPairUri = flowStatus?.pairUri || activeSession?.pairUri || '';
  const currentRoomCode = flowStatus?.roomCode || activeSession?.roomCode || '';
  const pairedDevices = overview?.pairedDevices ?? [];
  const officialUnlocked = Boolean(overview?.relay.officialUnlocked);
  const hasCustom = Boolean(overview?.relay.hasCustom);
  const isCustomActive = overview?.relay.mode === 'custom';
  const relayStatusLabel = !officialUnlocked
    ? pingResult
      ? pingResult.text
      : hasCustom
        ? '自定义中继'
        : '未配置中继'
    : pingResult
      ? pingResult.text
      : relayTabMode === 'custom' && !isCustomActive
        ? '未保存自定义中继'
        : isCustomActive
          ? '自定义中继'
          : '内置中继';

  const renderInteractiveFlowCard = () => {
    if (!activeSession || !flowStatus) return null;
    const st = flowStatus.state;

    if (st === 'ready_preview' && flowStatus.preview) {
      const pv = flowStatus.preview;
      return (
        <div className="cb-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-[14px] font-semibold text-[#1B2C2E]">
                {pv.sourceDevice || '远端设备'} · {formatBundleCounts(pv)}
              </div>
              {pv.profileNames.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {pv.profileNames.map((name, idx) => (
                    <span
                      key={`${name}-${idx}`}
                      className="px-2.5 py-0.5 rounded-lg cb-badge-jade text-[12px] font-medium"
                    >
                      {name}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="inline-flex p-1 rounded-xl bg-[#DCE5E4] border border-[#C4D2D0]">
            <button
              type="button"
              onClick={() => setImportMode('merge')}
              className={`px-3.5 py-1.5 rounded-lg text-[13px] font-medium transition-colors ${
                importMode === 'merge'
                  ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                  : 'text-[#4C6366] hover:text-[#1B2C2E]'
              }`}
            >
              合并
            </button>
            <button
              type="button"
              onClick={() => setImportMode('overwrite')}
              className={`px-3.5 py-1.5 rounded-lg text-[13px] font-medium transition-colors ${
                importMode === 'overwrite'
                  ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#AA303B]'
                  : 'text-[#4C6366] hover:text-[#1B2C2E]'
              }`}
            >
              覆盖
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={applyingPreview}
              onClick={() => void handleApplyPreview()}
              className="cb-btn-primary px-5 py-2 rounded-xl text-[13px] font-semibold inline-flex items-center gap-1.5"
            >
              {applyingPreview && <Loader2 className="w-4 h-4 animate-spin" />}
              应用
            </button>
            <button
              type="button"
              disabled={applyingPreview}
              onClick={() => void resetActiveFlow(true)}
              className="cb-btn-secondary px-4 py-2 rounded-xl text-[13px] font-medium text-[#4C6366]"
            >
              放弃
            </button>
          </div>
        </div>
      );
    }

    if (st === 'completed') {
      return (
        <div className="cb-card p-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[#136643]">
            <Check className="w-4 h-4" />
            <span>{flowStatus.message || '已完成'}</span>
          </div>
          <button
            type="button"
            onClick={() => void resetActiveFlow(false)}
            className="cb-btn-secondary px-3.5 py-1.5 rounded-xl text-[13px] font-medium text-[#1B2C2E]"
          >
            完成
          </button>
        </div>
      );
    }

    if (st === 'error' || st === 'cancelled') {
      return (
        <div className="cb-card p-5 flex items-center justify-between gap-3 border-[#E3B9BC]">
          <span className="text-[13px] font-medium text-[#AA303B]">
            {flowStatus.message || '已取消'}
          </span>
          <button
            type="button"
            onClick={() => void resetActiveFlow(false)}
            className="cb-btn-secondary px-3.5 py-1.5 rounded-xl text-[13px] font-medium text-[#1B2C2E]"
          >
            返回
          </button>
        </div>
      );
    }

    return (
      <div className="cb-card p-5 space-y-4">
        {activeSession.role === 'initiator' && (currentPairUri || currentRoomCode) && (
          <div className="flex flex-col sm:flex-row items-center gap-5">
            {currentPairUri && activeSession.mode !== 2 && (
              <QrCodeSvg value={currentPairUri} size={176} />
            )}
            <div className="flex-1 space-y-3 text-center sm:text-left">
              {currentRoomCode && (
                <div className="flex items-center justify-center sm:justify-start gap-2">
                  <span className="font-mono text-[22px] font-bold tracking-[0.16em] text-[#1B2C2E] px-3.5 py-2 rounded-xl bg-[#E8EEED] border border-[#C4D2D0] select-all">
                    {formatRoomCode(currentRoomCode)}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        formatRoomCode(currentRoomCode),
                        'room',
                        '房间码已复制',
                      )
                    }
                    className="cb-btn-secondary p-2.5 rounded-xl text-[#1B2C2E]"
                    title="复制房间码"
                  >
                    {copiedKey === 'room' ? (
                      <Check className="w-4 h-4 text-[#136643]" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                {currentPairUri && activeSession.mode !== 2 && (
                  <button
                    type="button"
                    onClick={() => void copyText(currentPairUri, 'uri', '链接已复制')}
                    className="cb-btn-secondary px-3 py-1.5 rounded-xl text-[13px] font-medium text-[#1B2C2E] inline-flex items-center gap-1.5"
                  >
                    {copiedKey === 'uri' ? (
                      <Check className="w-3.5 h-3.5 text-[#136643]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    复制链接
                  </button>
                )}
                {countdown > 0 && (
                  <span className="px-2.5 py-1 rounded-lg cb-badge-jade text-[12px] font-mono font-medium">
                    {fmtCountdown(countdown)}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {st === 'awaiting_sas_input' && (
          <div className="rounded-xl bg-[#E8EEED] border border-[#C4D2D0] p-4 space-y-3">
            <div className="text-[13px] font-semibold text-[#1B2C2E]">
              {flowStatus.message || '输入对端 6 位核验码'}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={sasDraft}
                onChange={(e) => setSasDraft(e.target.value.replace(/\D/g, '').slice(0, 6))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && sasDraft.length === 6) void handleSubmitSas();
                }}
                placeholder="000000"
                className="cb-input w-40 px-3.5 py-2 rounded-xl font-mono text-[18px] font-bold tracking-[0.22em] text-center text-[#1B2C2E]"
              />
              <button
                type="button"
                disabled={submittingSas || sasDraft.length !== 6}
                onClick={() => void handleSubmitSas()}
                className="cb-btn-primary px-4 py-2 rounded-xl text-[13px] font-semibold"
              >
                确认
              </button>
            </div>
          </div>
        )}

        {st === 'awaiting_sas_confirm' && (
          <div className="rounded-xl bg-[#E8EEED] border border-[#C4D2D0] p-4 space-y-3">
            <div className="text-[13px] font-medium text-[#4C6366]">核验码</div>
            <div className="font-mono text-[26px] font-bold tracking-[0.26em] text-[#0B5A54]">
              {flowStatus.sas || '------'}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={submittingSas}
                onClick={() => void handleConfirmSas(true)}
                className="cb-btn-primary px-4 py-2 rounded-xl text-[13px] font-semibold"
              >
                一致，确认
              </button>
              <button
                type="button"
                disabled={submittingSas}
                onClick={() => void handleConfirmSas(false)}
                className="cb-btn-secondary px-4 py-2 rounded-xl text-[13px] font-medium text-[#AA303B]"
              >
                拒绝
              </button>
            </div>
          </div>
        )}

        {(st === 'waiting_peer' || st === 'transferring') && (
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-[13px] font-medium text-[#4C6366]">
              <Loader2 className="w-4 h-4 animate-spin text-[#0F766E]" />
              <span>{st === 'transferring' ? '传输中...' : '等待连接...'}</span>
            </div>
            <button
              type="button"
              onClick={() => void resetActiveFlow(true)}
              className="cb-btn-secondary px-3.5 py-1.5 rounded-xl text-[13px] font-medium text-[#AA303B]"
            >
              取消
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Top Relay & Local Device Bar */}
      <div className="cb-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {officialUnlocked ? (
            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex p-1 rounded-xl bg-[#DCE5E4] border border-[#C4D2D0]">
                <button
                  type="button"
                  disabled={savingRelay}
                  onClick={() => void handleSelectRelayTab('default')}
                  className={`px-3.5 py-1.5 rounded-lg text-[13px] font-medium transition-colors ${
                    relayTabMode === 'default'
                      ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                      : 'text-[#4C6366] hover:text-[#1B2C2E]'
                  }`}
                >
                  内置中继
                </button>
                <button
                  type="button"
                  disabled={savingRelay}
                  onClick={() => void handleSelectRelayTab('custom')}
                  className={`px-3.5 py-1.5 rounded-lg text-[13px] font-medium transition-colors ${
                    relayTabMode === 'custom'
                      ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                      : 'text-[#4C6366] hover:text-[#1B2C2E]'
                  }`}
                >
                  自定义中继
                </button>
              </div>

              <div className="flex items-center gap-2 text-[13px] font-medium">
                <span
                  className={`w-2 h-2 rounded-full ${
                    pingResult === null
                      ? 'bg-[#0F766E]'
                      : pingResult.ok
                        ? 'bg-[#136643]'
                        : 'bg-[#AA303B]'
                  }`}
                />
                <span
                  className={
                    pingResult && !pingResult.ok ? 'text-[#AA303B]' : 'text-[#1B2C2E]'
                  }
                >
                  {relayStatusLabel}
                </span>
                <button
                  type="button"
                  disabled={testingRelay || savingRelay}
                  onClick={() => void handleTestRelay()}
                  className="cb-btn-secondary px-2.5 py-1 rounded-lg text-[12px] font-semibold text-[#0B5A54] inline-flex items-center gap-1"
                >
                  {testingRelay && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  测试
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-2 text-[13px] font-medium">
                <span
                  className={`w-2 h-2 rounded-full ${
                    !hasCustom && pingResult === null
                      ? 'bg-[#6F8588]'
                      : pingResult === null
                        ? 'bg-[#0F766E]'
                        : pingResult.ok
                          ? 'bg-[#136643]'
                          : 'bg-[#AA303B]'
                  }`}
                />
                <span
                  onClick={handleStealthTap}
                  className={`select-none cursor-default ${
                    pingResult && !pingResult.ok
                      ? 'text-[#AA303B]'
                      : hasCustom
                        ? 'text-[#1B2C2E]'
                        : 'text-[#4C6366]'
                  }`}
                >
                  {relayStatusLabel}
                </span>
              </div>

              {hasCustom && (
                <button
                  type="button"
                  disabled={testingRelay || savingRelay}
                  onClick={() => void handleTestRelay()}
                  className="cb-btn-secondary px-2.5 py-1 rounded-lg text-[12px] font-semibold text-[#0B5A54] inline-flex items-center gap-1"
                >
                  {testingRelay && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  测试
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowCustomForm((prev) => !prev)}
                className="cb-btn-secondary px-2.5 py-1 rounded-lg text-[12px] font-medium text-[#1B2C2E]"
              >
                {showCustomForm ? '收起' : hasCustom ? '更换中继' : '配置中继'}
              </button>
            </div>
          )}

          {/* Device Name */}
          <div className="flex items-center gap-2">
            {editingLabel ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={labelDraft}
                  onChange={(e) => setLabelDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSaveDeviceLabel();
                    if (e.key === 'Escape') {
                      setEditingLabel(false);
                      setLabelDraft(overview?.localDeviceLabel || '');
                    }
                  }}
                  className="cb-input px-2.5 py-1 rounded-lg text-[13px] w-36 text-[#1B2C2E]"
                />
                <button
                  type="button"
                  disabled={savingLabel}
                  onClick={() => void handleSaveDeviceLabel()}
                  className="cb-btn-primary px-2.5 py-1 rounded-lg text-[12px] font-semibold"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingLabel(false);
                    setLabelDraft(overview?.localDeviceLabel || '');
                  }}
                  className="cb-btn-secondary p-1 rounded-lg text-[#4C6366]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setLabelDraft(overview?.localDeviceLabel || '');
                  setEditingLabel(true);
                }}
                className="cb-btn-secondary px-3 py-1.5 rounded-xl text-[13px] font-medium text-[#1B2C2E] inline-flex items-center gap-1.5"
              >
                <Laptop className="w-3.5 h-3.5 text-[#0F766E]" />
                <span>{overview?.localDeviceLabel || '本机'}</span>
                <Edit3 className="w-3 h-3 text-[#4C6366]" />
              </button>
            )}
          </div>
        </div>

        {((officialUnlocked && relayTabMode === 'custom') ||
          (!officialUnlocked && showCustomForm)) && (
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                value={customUriDraft}
                onChange={(e) => setCustomUriDraft(e.target.value)}
                placeholder="synctool://relay?..."
                className="cb-input flex-1 min-w-[220px] px-3.5 py-2 rounded-xl font-mono text-[13px] text-[#1B2C2E]"
              />
              <button
                type="button"
                disabled={savingRelay || !customUriDraft.trim()}
                onClick={() => void handleSaveCustomRelay()}
                className="cb-btn-primary px-4 py-2 rounded-xl text-[13px] font-semibold"
              >
                保存
              </button>
              <button
                type="button"
                onClick={() => setShowSetupGuide((prev) => !prev)}
                className="cb-btn-secondary px-3.5 py-2 rounded-xl text-[13px] font-medium text-[#0B5A54]"
              >
                {showSetupGuide ? '收起说明' : '搭建说明'}
              </button>
            </div>

            {showSetupGuide && (
              <div className="rounded-xl bg-[#E8EEED] border border-[#C4D2D0] p-3.5 space-y-2.5 text-[12px] text-[#1B2C2E]">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">
                      1. 初始化并输出中继链接（将 1.2.3.4 替换为服务器公网 IP）
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(RELAY_INIT_CMD, 'cmd-init', '命令已复制')}
                      className="cb-btn-secondary px-2.5 py-1 rounded-lg text-[12px] font-medium text-[#0B5A54] inline-flex items-center gap-1 shrink-0"
                    >
                      {copiedKey === 'cmd-init' ? (
                        <Check className="w-3.5 h-3.5 text-[#136643]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      复制
                    </button>
                  </div>
                  <pre className="p-2.5 rounded-lg bg-[#DCE5E4] font-mono text-[12px] text-[#1B2C2E] overflow-x-auto select-all">
                    {RELAY_INIT_CMD}
                  </pre>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">
                      2. 启动中继服务（需放行 TCP 54843 端口）
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(RELAY_RUN_CMD, 'cmd-run', '命令已复制')}
                      className="cb-btn-secondary px-2.5 py-1 rounded-lg text-[12px] font-medium text-[#0B5A54] inline-flex items-center gap-1 shrink-0"
                    >
                      {copiedKey === 'cmd-run' ? (
                        <Check className="w-3.5 h-3.5 text-[#136643]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      复制
                    </button>
                  </div>
                  <pre className="p-2.5 rounded-lg bg-[#DCE5E4] font-mono text-[12px] text-[#1B2C2E] overflow-x-auto select-all">
                    {RELAY_RUN_CMD}
                  </pre>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[#4C6366]">
                  <span>3. 将步骤 1 输出的 synctool://relay?... 链接粘贴至上方保存。</span>
                  <button
                    type="button"
                    onClick={() => void copyText(RELAY_REPO_URL, 'repo-url', '仓库地址已复制')}
                    className="cb-btn-secondary px-2.5 py-1 rounded-lg text-[12px] font-medium text-[#0B5A54] inline-flex items-center gap-1"
                  >
                    {copiedKey === 'repo-url' ? (
                      <Check className="w-3.5 h-3.5 text-[#136643]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    开源地址
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Sub-navigation: 发送 / 接收 / 设备 */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="inline-flex p-1 rounded-xl bg-[#DCE5E4] border border-[#C4D2D0]">
          <button
            type="button"
            onClick={() => setSubTab('send')}
            className={`px-4 py-1.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
              subTab === 'send'
                ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                : 'text-[#4C6366] hover:text-[#1B2C2E]'
            }`}
          >
            <ArrowUpFromLine className="w-4 h-4" />
            发送
          </button>
          <button
            type="button"
            onClick={() => setSubTab('receive')}
            className={`px-4 py-1.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
              subTab === 'receive'
                ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                : 'text-[#4C6366] hover:text-[#1B2C2E]'
            }`}
          >
            <ArrowDownToLine className="w-4 h-4" />
            接收
          </button>
          <button
            type="button"
            onClick={() => setSubTab('devices')}
            className={`px-4 py-1.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
              subTab === 'devices'
                ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                : 'text-[#4C6366] hover:text-[#1B2C2E]'
            }`}
          >
            <Link2 className="w-4 h-4" />
            设备
            {inboxItems.length > 0 ? (
              <span className="px-1.5 py-0.5 rounded-full bg-[#136643] text-white text-[12px] font-bold leading-none">
                {inboxItems.length}
              </span>
            ) : pairedDevices.length > 0 ? (
              <span className="px-1.5 py-0.5 rounded-full bg-[#D4E8E5] text-[#0B5A54] text-[12px] font-semibold leading-none">
                {pairedDevices.length}
              </span>
            ) : null}
          </button>
        </div>

        {/* Sync scope selector for Send & Paired Push */}
        {(subTab === 'send' || subTab === 'devices') && (
          <div className="inline-flex p-1 rounded-xl bg-[#DCE5E4] border border-[#C4D2D0]">
            <button
              type="button"
              onClick={() => setSyncScope('all')}
              className={`px-3 py-1 rounded-lg text-[12px] font-semibold transition-colors ${
                syncScope === 'all'
                  ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                  : 'text-[#4C6366] hover:text-[#1B2C2E]'
              }`}
            >
              全部 ({snapshot.outputs.length})
            </button>
            <button
              type="button"
              disabled={!snapshot.activeOutputId}
              onClick={() => setSyncScope('active')}
              className={`px-3 py-1 rounded-lg text-[12px] font-semibold transition-colors ${
                syncScope === 'active'
                  ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                  : 'text-[#4C6366] hover:text-[#1B2C2E]'
              }`}
            >
              当前订阅
            </button>
          </div>
        )}
      </div>

      {/* Last import summary banner */}
      {lastSummary && (
        <div className="cb-card px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[#136643]">
            <Check className="w-4 h-4" />
            <span>
              {(lastSummary.nodesAdded ?? 0) +
                (lastSummary.nodesUpdated ?? 0) +
                (lastSummary.templatesAdded ?? 0) +
                (lastSummary.templatesUpdated ?? 0) >
              0
                ? `已同步（节点 +${lastSummary.nodesAdded ?? 0}/更新 ${lastSummary.nodesUpdated ?? 0} · 模板 +${lastSummary.templatesAdded ?? 0}/更新 ${lastSummary.templatesUpdated ?? 0} · 订阅 +${lastSummary.outputsAdded ?? lastSummary.profilesAdded}/更新 ${lastSummary.outputsUpdated ?? lastSummary.profilesUpdated}）`
                : `已同步（新增 ${lastSummary.profilesAdded}，更新 ${lastSummary.profilesUpdated}，共 ${lastSummary.totalProfiles} 套）`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setLastSummary(null)}
            className="cb-btn-secondary px-2.5 py-1 rounded-lg text-[12px] font-medium text-[#4C6366]"
          >
            关闭
          </button>
        </div>
      )}

      {/* Active interactive session card */}
      {activeSession && renderInteractiveFlowCard()}

      {/* Tab 1: 发送 */}
      {subTab === 'send' && !activeSession && (
        <div className="cb-card p-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setSendMode(1)}
              className={`p-3.5 rounded-xl border text-left transition-all ${
                sendMode === 1
                  ? 'bg-[#D4E8E5] border-[#9AC4BD] text-[#0B5A54]'
                  : 'bg-[#E8EEED] border-[#C4D2D0] text-[#1B2C2E] hover:border-[#A6B9B6]'
              }`}
            >
              <div className="flex items-center gap-2 text-[14px] font-semibold">
                <QrCode className="w-4 h-4" />
                <span>二维码</span>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setSendMode(2)}
              className={`p-3.5 rounded-xl border text-left transition-all ${
                sendMode === 2
                  ? 'bg-[#D4E8E5] border-[#9AC4BD] text-[#0B5A54]'
                  : 'bg-[#E8EEED] border-[#C4D2D0] text-[#1B2C2E] hover:border-[#A6B9B6]'
              }`}
            >
              <div className="flex items-center gap-2 text-[14px] font-semibold">
                <KeyRound className="w-4 h-4" />
                <span>房间码</span>
              </div>
            </button>
          </div>

          {isCustomActive && sendMode === 1 && (
            <label className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#E8EEED] border border-[#C4D2D0] cursor-pointer">
              <span className="text-[13px] font-medium text-[#1B2C2E]">携带自定义中继</span>
              <input
                type="checkbox"
                checked={includeRelay}
                onChange={(e) => setIncludeRelay(e.target.checked)}
                className="w-4 h-4 accent-[#0F766E]"
              />
            </label>
          )}

          <button
            type="button"
            disabled={flowStarting || (snapshot.outputs.length === 0 && snapshot.nodes.length === 0)}
            onClick={() => void handleStartOneshotSend()}
            className="cb-btn-primary w-full py-2.5 rounded-xl text-[14px] font-semibold inline-flex items-center justify-center gap-2"
          >
            {flowStarting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : sendMode === 1 ? (
              <QrCode className="w-4 h-4" />
            ) : (
              <KeyRound className="w-4 h-4" />
            )}
            {sendMode === 1 ? '生成二维码' : '生成房间码'}
          </button>
        </div>
      )}

      {/* Tab 2: 接收 */}
      {subTab === 'receive' && !activeSession && (
        <div className="cb-card p-5 space-y-4">
          <input
            type="text"
            value={receiveInput}
            onChange={(e) => setReceiveInput(formatCodeOrUriInput(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && isReadySyncInput(receiveInput)) {
                void handleStartReceive();
              }
            }}
            placeholder="XXXX-XXXX 或 synctool://pair?..."
            className={`cb-input w-full px-4 py-3 rounded-xl font-mono text-[#1B2C2E] ${
              /^synctool:\/\//i.test(receiveInput)
                ? 'text-[13px]'
                : 'text-center text-[18px] font-bold tracking-[0.2em]'
            }`}
          />
          <button
            type="button"
            disabled={flowStarting || !isReadySyncInput(receiveInput)}
            onClick={() => void handleStartReceive()}
            className="cb-btn-primary w-full py-2.5 rounded-xl text-[14px] font-semibold inline-flex items-center justify-center gap-2"
          >
            {flowStarting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <ArrowDownToLine className="w-4 h-4" />
            )}
            连接接收
          </button>
        </div>
      )}

      {/* Tab 3: 设备 & 收件箱 */}
      {subTab === 'devices' && (
        <div className="space-y-4">
          {/* Inbox */}
          {inboxItems.length > 0 && (
            <div className="cb-card p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[14px] font-semibold text-[#1B2C2E]">
                  <Inbox className="w-4 h-4 text-[#0F766E]" />
                  <span>收件箱 ({inboxItems.length})</span>
                </div>
                <div className="flex items-center gap-2">
                  <div className="inline-flex p-0.5 rounded-lg bg-[#DCE5E4] border border-[#C4D2D0]">
                    <button
                      type="button"
                      onClick={() => setImportMode('merge')}
                      className={`px-2.5 py-1 rounded-md text-[12px] font-semibold ${
                        importMode === 'merge'
                          ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                          : 'text-[#4C6366]'
                      }`}
                    >
                      合并
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportMode('overwrite')}
                      className={`px-2.5 py-1 rounded-md text-[12px] font-semibold ${
                        importMode === 'overwrite'
                          ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#AA303B]'
                          : 'text-[#4C6366]'
                      }`}
                    >
                      覆盖
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={loadingInbox}
                    onClick={() => void refreshInbox()}
                    className="cb-btn-secondary p-1.5 rounded-lg text-[#4C6366]"
                    title="刷新"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingInbox ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                {inboxItems.map((item) => (
                  <div
                    key={item.itemId}
                    className="rounded-xl bg-[#E8EEED] border border-[#C4D2D0] px-4 py-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[#1B2C2E] truncate">
                        {item.senderLabel || '已配对设备'} · {formatBundleCounts(item)}
                      </div>
                      {item.profileNames.length > 0 && (
                        <div className="text-[12px] text-[#4C6366] truncate mt-0.5">
                          {item.profileNames.join(' · ')}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={
                          applyingInboxId === item.itemId ||
                          dismissingInboxId === item.itemId
                        }
                        onClick={() => void handleApplyInbox(item)}
                        className="cb-btn-primary px-3 py-1.5 rounded-lg text-[12px] font-semibold inline-flex items-center gap-1"
                      >
                        {applyingInboxId === item.itemId && (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        )}
                        应用
                      </button>
                      <button
                        type="button"
                        disabled={
                          applyingInboxId === item.itemId ||
                          dismissingInboxId === item.itemId
                        }
                        onClick={() => void handleDismissInbox(item.itemId)}
                        className="cb-btn-secondary p-1.5 rounded-lg text-[#AA303B]"
                        title="删除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Paired Devices List */}
          <div className="cb-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[14px] font-semibold text-[#1B2C2E]">
                已配对设备 ({pairedDevices.length})
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loadingInbox}
                  onClick={() => void refreshInbox()}
                  className="cb-btn-secondary px-3 py-1.5 rounded-xl text-[12px] font-medium text-[#1B2C2E] inline-flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingInbox ? 'animate-spin' : ''}`} />
                  检查收件箱
                </button>
                <button
                  type="button"
                  onClick={() => setShowPairPanel((v) => !v)}
                  className="cb-btn-primary px-3 py-1.5 rounded-xl text-[12px] font-semibold inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  配对新设备
                </button>
              </div>
            </div>

            {showPairPanel && !activeSession && (
              <div className="rounded-xl bg-[#E8EEED] border border-[#C4D2D0] p-4 space-y-3">
                <div className="inline-flex p-1 rounded-xl bg-[#DCE5E4] border border-[#C4D2D0]">
                  <button
                    type="button"
                    onClick={() => setPairPanelRole('create')}
                    className={`px-3 py-1 rounded-lg text-[12px] font-semibold ${
                      pairPanelRole === 'create'
                        ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                        : 'text-[#4C6366]'
                    }`}
                  >
                    生成配对码
                  </button>
                  <button
                    type="button"
                    onClick={() => setPairPanelRole('join')}
                    className={`px-3 py-1 rounded-lg text-[12px] font-semibold ${
                      pairPanelRole === 'join'
                        ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                        : 'text-[#4C6366]'
                    }`}
                  >
                    输入配对码
                  </button>
                </div>

                {pairPanelRole === 'create' ? (
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="inline-flex p-1 rounded-xl bg-[#DCE5E4] border border-[#C4D2D0]">
                      <button
                        type="button"
                        onClick={() => setPairCreateMode(1)}
                        className={`px-3 py-1 rounded-lg text-[12px] font-semibold ${
                          pairCreateMode === 1
                            ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                            : 'text-[#4C6366]'
                        }`}
                      >
                        二维码
                      </button>
                      <button
                        type="button"
                        onClick={() => setPairCreateMode(2)}
                        className={`px-3 py-1 rounded-lg text-[12px] font-semibold ${
                          pairCreateMode === 2
                            ? 'bg-[#F3F6F6] shadow-sm border border-[#C4D2D0] text-[#0B5A54]'
                            : 'text-[#4C6366]'
                        }`}
                      >
                        房间码
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={flowStarting}
                      onClick={() => void handleStartPairCreate()}
                      className="cb-btn-primary px-4 py-1.5 rounded-xl text-[13px] font-semibold inline-flex items-center gap-1.5"
                    >
                      {flowStarting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      开始配对
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={pairJoinInput}
                      onChange={(e) => setPairJoinInput(formatCodeOrUriInput(e.target.value))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && isReadySyncInput(pairJoinInput)) {
                          void handleStartPairJoin();
                        }
                      }}
                      placeholder="XXXX-XXXX 或 synctool://pair?..."
                      className="cb-input flex-1 px-3.5 py-2 rounded-xl font-mono text-[13px] text-[#1B2C2E]"
                    />
                    <button
                      type="button"
                      disabled={flowStarting || !isReadySyncInput(pairJoinInput)}
                      onClick={() => void handleStartPairJoin()}
                      className="cb-btn-primary px-4 py-2 rounded-xl text-[13px] font-semibold"
                    >
                      连接
                    </button>
                  </div>
                )}
              </div>
            )}

            {pairedDevices.length === 0 ? (
              <div className="py-8 text-center text-[13px] text-[#4C6366]">暂无已配对设备</div>
            ) : (
              <div className="space-y-2">
                {pairedDevices.map((dev) => {
                  const isMobile = ['android', 'ios'].includes(
                    (dev.platform || '').toLowerCase(),
                  );
                  const isPushing = pushingDeviceId === dev.deviceId;
                  const isRevoking = revokingDeviceId === dev.deviceId;
                  return (
                    <div
                      key={dev.deviceId}
                      className="rounded-xl bg-[#E8EEED] border border-[#C4D2D0] px-4 py-3 flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-[#D4E8E5] border border-[#9AC4BD] flex items-center justify-center text-[#0B5A54] shrink-0">
                          {isMobile ? (
                            <Smartphone className="w-4 h-4" />
                          ) : (
                            <Laptop className="w-4 h-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="text-[14px] font-semibold text-[#1B2C2E] truncate">
                            {dev.label}
                          </div>
                          <div className="text-[12px] text-[#4C6366]">
                            {dev.platform || '设备'}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={
                            isPushing ||
                            isRevoking ||
                            (snapshot.outputs.length === 0 && snapshot.nodes.length === 0)
                          }
                          onClick={() => void handlePushToDevice(dev, 'auto')}
                          className="cb-btn-primary px-3.5 py-1.5 rounded-xl text-[12px] font-semibold inline-flex items-center gap-1.5"
                        >
                          {isPushing ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          推送
                        </button>
                        <button
                          type="button"
                          disabled={isPushing || isRevoking}
                          onClick={() => void handleRevokeDevice(dev)}
                          className="cb-btn-secondary p-1.5 rounded-xl text-[#AA303B]"
                          title="移除"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {showUnlockModal && (
        <ModalShell
          title="验证"
          onClose={() => {
            if (!unlockingRelay) setShowUnlockModal(false);
          }}
          disabled={unlockingRelay}
          maxWidthClass="max-w-sm"
          footer={
            <>
              <button
                type="button"
                disabled={unlockingRelay}
                onClick={() => setShowUnlockModal(false)}
                className="cb-btn-secondary px-4 py-2 rounded-xl text-[13px] font-medium text-[#4C6366]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={unlockingRelay || !unlockCodeDraft.trim()}
                onClick={() => void handleUnlockOfficialRelay()}
                className="cb-btn-primary px-4 py-2 rounded-xl text-[13px] font-semibold inline-flex items-center gap-1.5"
              >
                {unlockingRelay && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                确定
              </button>
            </>
          }
        >
          <input
            type="password"
            autoFocus
            value={unlockCodeDraft}
            onChange={(e) => setUnlockCodeDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !unlockingRelay) {
                void handleUnlockOfficialRelay();
              }
            }}
            placeholder="请输入验证码"
            className="cb-input w-full px-3.5 py-2.5 rounded-xl text-[14px] text-[#1B2C2E]"
          />
        </ModalShell>
      )}
    </div>
  );
};
