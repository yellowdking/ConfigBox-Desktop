import { invokeRpc as invoke } from './platform';
import type {
  ConfigTemplate,
  ExternalSubscription,
  LatencyState,
  OutputSubscription,
  ProxyNode,
  SpeedtestRequest,
  SyncApplyResponse,
  SyncDirectSendResult,
  SyncFlowSession,
  SyncFlowStatus,
  SyncInboxItem,
  SyncOverview,
  SyncPingInfo,
  SyncRelayStatus,
  WorkspaceSnapshot,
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
  getSnapshot(): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('get_snapshot');
  },

  selectOutput(outputId: string): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('select_output', { outputId });
  },

  // Global Node Library
  importNodesRaw(rawText: string, tags: string[]): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('import_nodes_raw', { rawText, tags });
  },

  updateGlobalNode(node: ProxyNode): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('update_global_node', { node });
  },

  renameGlobalNode(nodeId: string, newName: string): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('rename_global_node', { nodeId, newName });
  },

  deleteGlobalNodes(nodeIds: string[]): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('delete_global_nodes', { nodeIds });
  },

  reorderGlobalNodes(orderedIds: string[]): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('reorder_global_nodes', { orderedIds });
  },

  reorderNodesByTags(tagOrder: string[]): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('reorder_nodes_by_tags', { tagOrder });
  },

  batchTagNodes(
    nodeIds: string[],
    tags: string[],
    mode: 'add' | 'replace' | 'remove',
  ): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('batch_tag_nodes', { nodeIds, tags, mode });
  },

  batchRenameNodes(
    nodeIds: string[],
    prefix: string,
    findText: string,
    replaceText: string,
  ): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('batch_rename_nodes', {
      nodeIds,
      prefix,
      findText,
      replaceText,
    });
  },

  batchBindRelay(nodeIds: string[], entryProxy?: string | null): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('batch_bind_relay', {
      nodeIds,
      entryProxy: entryProxy ?? null,
    });
  },

  resolveDomainIps(domain: string): Promise<string[]> {
    return invoke<string[]>('resolve_domain_ips', { domain });
  },

  convertNodesDomainToIp(nodeIds: string[], chosenIp?: string): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('convert_nodes_domain_to_ip', {
      nodeIds,
      chosenIp: chosenIp ?? null,
    });
  },

  restoreNodesDomain(nodeIds: string[]): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('restore_nodes_domain', { nodeIds });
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

  // External Subscriptions
  upsertExternalSubscription(
    sub: ExternalSubscription,
    fetchNow = true,
  ): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('upsert_external_subscription', { sub, fetchNow });
  },

  refreshExternalSubscription(subId: string): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('refresh_external_subscription', { subId });
  },

  refreshAllExternalSubscriptions(): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('refresh_all_external_subscriptions');
  },

  deleteExternalSubscription(
    subId: string,
    removeNodes: boolean,
  ): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('delete_external_subscription', {
      subId,
      removeNodes,
    });
  },

  // Templates
  createTemplateFromPreset(
    presetId: string,
    name?: string,
  ): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('create_template_from_preset', {
      presetId,
      name: name ?? null,
    });
  },

  importTemplateYaml(
    name: string,
    rawYaml: string,
    alsoImportNodes: boolean,
    nodeTag?: string,
  ): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('import_template_yaml', {
      name,
      rawYaml,
      alsoImportNodes,
      nodeTag: nodeTag ?? null,
    });
  },

  saveTemplate(template: ConfigTemplate): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('save_template', { template });
  },

  duplicateTemplate(templateId: string, newName?: string): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('duplicate_template', {
      templateId,
      newName: newName ?? null,
    });
  },

  deleteTemplate(templateId: string): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('delete_template', { templateId });
  },

  importFullClashUrl(
    url: string,
    name: string | undefined,
    alsoCreateTemplate: boolean,
    alsoCreateOutput: boolean,
  ): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('import_full_clash_url', {
      url,
      name: name ?? null,
      alsoCreateTemplate,
      alsoCreateOutput,
    });
  },

  // Output Subscriptions
  createOutput(output: OutputSubscription): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('create_output', { output });
  },

  updateOutput(output: OutputSubscription): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('update_output', { output });
  },

  deleteOutput(outputId: string): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('delete_output', { outputId });
  },

  reorderOutputs(orderedIds: string[]): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('reorder_outputs', { orderedIds });
  },

  compileOutputPreview(outputId: string): Promise<string> {
    return invoke<string>('compile_output_preview', { outputId });
  },

  previewCompiledOutput(output: OutputSubscription): Promise<string> {
    return invoke<string>('preview_compiled_output', { output });
  },

  resetOutputBoardFromTemplate(outputId: string): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('reset_output_board_from_template', { outputId });
  },

  autoGroupOutputByRegion(outputId: string): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('auto_group_output_by_region', { outputId });
  },

  // Speedtest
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

  // Local HTTP Server & OS Integration
  toggleSubServer(running: boolean, port?: number): Promise<WorkspaceSnapshot> {
    return invoke<WorkspaceSnapshot>('toggle_sub_server', {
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

  // Cross-Device Sync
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
