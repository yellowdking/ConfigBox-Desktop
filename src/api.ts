import { invoke } from '@tauri-apps/api/core';
import type {
  DonorSelectionInput,
  LatencyState,
  NodeSubscription,
  PoolSnapshot,
  ProxyNode,
  SpeedtestRequest,
  SplitProfile,
  SyncApplyResponse,
  SyncDirectSendResult,
  SyncFlowSession,
  SyncFlowStatus,
  SyncInboxItem,
  SyncOverview,
  SyncPingInfo,
  SyncRelayStatus,
} from './types';

function normalizeSpeedtestItem(val: unknown): LatencyState {
  if (typeof val === 'number') {
    return { testing: false, phase: 'done', latencyMs: val };
  }
  if (!val || typeof val !== 'object') {
    return { testing: false, phase: 'done', latencyMs: null, error: '超时' };
  }
  const obj = val as Record<string, unknown>;
  const latencyMs =
    typeof obj.latencyMs === 'number' && obj.latencyMs >= 0 ? obj.latencyMs : null;
  const rawSpeedMBps =
    typeof obj.speedMBps === 'number'
      ? obj.speedMBps
      : typeof obj.speedMbps === 'number'
        ? obj.speedMbps
        : null;
  const downMbps =
    typeof obj.downMbps === 'number'
      ? obj.downMbps
      : rawSpeedMBps !== null
        ? rawSpeedMBps * 8
        : null;
  const speedMBps =
    rawSpeedMBps !== null
      ? rawSpeedMBps
      : downMbps !== null
        ? downMbps / 8
        : null;
  const egressIp =
    typeof obj.egressIp === 'string' && obj.egressIp.trim().length > 0
      ? obj.egressIp.trim()
      : null;
  const rawErr =
    typeof obj.error === 'string' && obj.error.trim().length > 0
      ? obj.error.trim()
      : null;

  return {
    testing: false,
    phase: 'done',
    latencyMs,
    speedMBps,
    downMbps,
    egressIp,
    error: rawErr ?? (latencyMs === null ? '超时' : null),
  };
}

export const api = {
  getSnapshot(): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('get_snapshot');
  },

  selectProfile(profileId: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('select_profile', { profileId });
  },

  createBlankProfile(name: string, withStarter = true): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('create_blank_profile', { name, withStarter });
  },

  importYaml(name: string, rawYaml: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('import_yaml', { name, rawYaml });
  },

  importUrl(url: string, name?: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('import_url', { url, name: name ?? null });
  },

  renameProfile(profileId: string, newName: string, alias?: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('rename_profile', {
      profileId,
      newName,
      alias: alias ?? null,
    });
  },

  deleteProfile(profileId: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('delete_profile', { profileId });
  },

  refreshProfileSubscription(profileId: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('refresh_profile_subscription', { profileId });
  },

  composeProfile(params: {
    name: string;
    baseProfileId: string;
    includeBaseGroups: boolean;
    includeBaseRules: boolean;
    donors: DonorSelectionInput[];
    selectedPoolKeys: string[];
    autoPopulateGroups: string[];
  }): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('compose_profile', {
      name: params.name,
      baseProfileId: params.baseProfileId,
      includeBaseGroups: params.includeBaseGroups,
      includeBaseRules: params.includeBaseRules,
      donors: params.donors,
      selectedPoolKeys: params.selectedPoolKeys,
      autoPopulateGroups: params.autoPopulateGroups,
    });
  },

  mixinFromDonor(params: {
    donorProfileId: string;
    groupNames: string[];
    ruleIds: string[];
    populateNodes: boolean;
  }): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('mixin_from_donor', {
      donorProfileId: params.donorProfileId,
      groupNames: params.groupNames,
      ruleIds: params.ruleIds,
      populateNodes: params.populateNodes,
    });
  },

  syncProfileFromPool(profileId?: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('sync_profile_from_pool', {
      profileId: profileId ?? null,
    });
  },

  saveActiveProfile(profile: SplitProfile, description?: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('save_active_profile', {
      profile,
      description: description ?? null,
    });
  },

  addNodesFromPool(
    poolKeys: string[],
    targetProfileId: string,
    targetGroups: string[],
  ): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('add_nodes_from_pool', {
      poolKeys,
      targetProfileId,
      targetGroups,
    });
  },

  transferNodes(
    nodeIds: string[],
    targetProfileId: string,
    moveNodes: boolean,
    targetGroups: string[],
  ): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('transfer_nodes', {
      nodeIds,
      targetProfileId,
      moveNodes,
      targetGroups,
    });
  },

  upsertNodeSubscription(sub: NodeSubscription, fetchNow = true): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('upsert_node_subscription', { sub, fetchNow });
  },

  refreshNodeSubscription(subId: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('refresh_node_subscription', { subId });
  },

  refreshAllNodeSubscriptions(): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('refresh_all_node_subscriptions');
  },

  deleteNodeSubscription(subId: string, removeNodes: boolean): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('delete_node_subscription', { subId, removeNodes });
  },

  async testNodesLatency(nodes: ProxyNode[]): Promise<Record<string, LatencyState>> {
    const raw = await invoke<unknown>('test_nodes_latency', { nodes });
    const result: Record<string, LatencyState> = {};
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (item && typeof item === 'object' && 'id' in item) {
          const entry = item as { id: string; latencyMs?: number | null; error?: string };
          result[entry.id] = {
            testing: false,
            latencyMs: entry.latencyMs ?? null,
            error: entry.error ?? (entry.latencyMs == null ? '超时' : undefined),
          };
        }
      }
      return result;
    }
    if (raw && typeof raw === 'object') {
      for (const [id, val] of Object.entries(raw as Record<string, unknown>)) {
        result[id] = normalizeSpeedtestItem(val);
      }
    }
    return result;
  },

  async runNodesSpeedtest(req: SpeedtestRequest): Promise<Record<string, LatencyState>> {
    const raw = await invoke<unknown>('run_nodes_speedtest', { req });
    const result: Record<string, LatencyState> = {};
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (item && typeof item === 'object' && 'id' in item) {
          const id = String((item as { id: unknown }).id);
          result[id] = normalizeSpeedtestItem(item);
        }
      }
      return result;
    }
    if (raw && typeof raw === 'object') {
      for (const [id, val] of Object.entries(raw as Record<string, unknown>)) {
        result[id] = normalizeSpeedtestItem(val);
      }
    }
    return result;
  },

  cancelNodesSpeedtest(): Promise<void> {
    return invoke<void>('cancel_nodes_speedtest');
  },

  resolveDomainIps(domain: string): Promise<string[]> {
    return invoke<string[]>('resolve_domain_ips', { domain });
  },

  convertNodesDomainToIp(nodeIds: string[], chosenIp?: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('convert_nodes_domain_to_ip', {
      nodeIds,
      chosenIp: chosenIp ?? null,
    });
  },

  restoreNodesDomain(nodeIds: string[]): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('restore_nodes_domain', { nodeIds });
  },

  parseRawNodeYaml(rawYaml: string): Promise<ProxyNode[]> {
    return invoke<ProxyNode[]>('parse_raw_node_yaml', { rawYaml });
  },

  exportNodesUris(nodes: ProxyNode[]): Promise<string[]> {
    return invoke<string[]>('export_nodes_uris', { nodes });
  },

  patchNodeRawYaml(
    node: ProxyNode,
    name: string,
    server: string,
    port: number,
    udp: boolean,
    dialerProxy?: string | null,
  ): Promise<ProxyNode> {
    return invoke<ProxyNode>('patch_node_raw_yaml', {
      node,
      name,
      server,
      port,
      udp,
      dialerProxy: dialerProxy ?? null,
    });
  },

  toggleSubServer(running: boolean, port?: number): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('toggle_sub_server', {
      running,
      port: port ?? null,
    });
  },

  openClashImport(subUrl: string): Promise<void> {
    return invoke<void>('open_clash_import', { subUrl });
  },

  openDataDir(): Promise<void> {
    return invoke<void>('open_data_dir');
  },

  syncGetOverview(): Promise<SyncOverview> {
    return invoke<SyncOverview>('sync_get_overview');
  },

  syncSetRelayMode(mode: 'default' | 'custom', customUri?: string): Promise<SyncRelayStatus> {
    return invoke<SyncRelayStatus>('sync_set_relay_mode', {
      mode,
      customUri: customUri ?? null,
    });
  },

  syncUnlockOfficialRelay(code: string): Promise<SyncRelayStatus> {
    return invoke<SyncRelayStatus>('sync_unlock_official_relay', { code });
  },

  syncSetDeviceLabel(label: string): Promise<string> {
    return invoke<string>('sync_set_device_label', { label });
  },

  syncPingRelay(draftUri?: string): Promise<SyncPingInfo> {
    return invoke<SyncPingInfo>('sync_ping_relay', {
      draftUri: draftUri ?? null,
    });
  },

  syncListInbox(): Promise<SyncInboxItem[]> {
    return invoke<SyncInboxItem[]>('sync_list_inbox');
  },

  syncStartWatchInbox(): Promise<boolean> {
    return invoke<boolean>('sync_start_watch_inbox');
  },

  syncStopWatchInbox(): Promise<boolean> {
    return invoke<boolean>('sync_stop_watch_inbox');
  },

  syncApplyInboxItem(
    itemId: string,
    importMode: 'merge' | 'overwrite',
  ): Promise<SyncApplyResponse> {
    return invoke<SyncApplyResponse>('sync_apply_inbox_item', { itemId, importMode });
  },

  syncDismissInboxItem(itemId: string): Promise<boolean> {
    return invoke<boolean>('sync_dismiss_inbox_item', { itemId });
  },

  syncRevokeDevice(deviceId: string): Promise<boolean> {
    return invoke<boolean>('sync_revoke_device', { deviceId });
  },

  syncSendToDevice(
    deviceId: string,
    deliveryMode: 'auto' | 'pipe',
    scope: 'all' | 'active' = 'all',
  ): Promise<SyncDirectSendResult> {
    return invoke<SyncDirectSendResult>('sync_send_to_device', {
      deviceId,
      deliveryMode,
      scope,
    });
  },

  syncStartPair(mode: 1 | 2, includeRelay: boolean): Promise<SyncFlowSession> {
    return invoke<SyncFlowSession>('sync_start_pair', { mode, includeRelay });
  },

  syncAcceptPair(codeOrUri: string): Promise<SyncFlowSession> {
    return invoke<SyncFlowSession>('sync_accept_pair', { codeOrUri });
  },

  syncStartOneshotSend(
    mode: 1 | 2,
    includeRelay: boolean,
    scope: 'all' | 'active' = 'all',
  ): Promise<SyncFlowSession> {
    return invoke<SyncFlowSession>('sync_start_oneshot_send', {
      mode,
      includeRelay,
      scope,
    });
  },

  syncStartReceive(codeOrUri: string): Promise<SyncFlowSession> {
    return invoke<SyncFlowSession>('sync_start_receive', { codeOrUri });
  },

  syncApplyPreview(
    previewId: string,
    importMode: 'merge' | 'overwrite',
  ): Promise<SyncApplyResponse> {
    return invoke<SyncApplyResponse>('sync_apply_preview', { previewId, importMode });
  },

  syncDiscardPreview(previewId: string): Promise<boolean> {
    return invoke<boolean>('sync_discard_preview', { previewId });
  },

  syncGetFlowStatus(sessionId: string): Promise<SyncFlowStatus> {
    return invoke<SyncFlowStatus>('sync_get_flow_status', { sessionId });
  },

  syncSubmitSas(sessionId: string, sasCode: string): Promise<boolean> {
    return invoke<boolean>('sync_submit_sas', { sessionId, sasCode });
  },

  syncConfirmSas(sessionId: string, approved: boolean): Promise<boolean> {
    return invoke<boolean>('sync_confirm_sas', { sessionId, approved });
  },

  syncCancelFlow(sessionId: string): Promise<boolean> {
    return invoke<boolean>('sync_cancel_flow', { sessionId });
  },
};

export function formatError(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return '操作失败';
  }
}
