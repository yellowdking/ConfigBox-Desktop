import { invoke } from '@tauri-apps/api/core';
import type {
  DesktopSettings,
  DonorSelectionInput,
  LatencyState,
  NodeSubscription,
  PoolSnapshot,
  ProxyNode,
  SplitProfile,
} from './types';

export interface SmartPastePayload {
  snapshot: PoolSnapshot;
  message: string;
}

function isPoolSnapshot(val: unknown): val is PoolSnapshot {
  return (
    typeof val === 'object' &&
    val !== null &&
    'profiles' in val &&
    'compiledYaml' in val &&
    'settings' in val
  );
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

  async smartPaste(text: string): Promise<SmartPastePayload> {
    const raw = await invoke<unknown>('smart_paste', { text });
    if (isPoolSnapshot(raw)) {
      return { snapshot: raw, message: '已导入' };
    }
    const obj = raw as { snapshot?: PoolSnapshot; message?: string };
    if (obj && obj.snapshot) {
      return {
        snapshot: obj.snapshot,
        message: obj.message || '已导入',
      };
    }
    throw new Error('粘贴解析异常');
  },

  renameProfile(profileId: string, newName: string, alias?: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('rename_profile', {
      profileId,
      newName,
      alias: alias ?? null,
    });
  },

  duplicateProfile(profileId: string): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('duplicate_profile', { profileId });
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

  undoAction(): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('undo_action');
  },

  redoAction(): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('redo_action');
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
        if (typeof val === 'number') {
          result[id] = { testing: false, latencyMs: val };
        } else if (val === null || val === undefined) {
          result[id] = { testing: false, latencyMs: null, error: '超时' };
        } else if (typeof val === 'object') {
          const obj = val as LatencyState;
          result[id] = {
            testing: false,
            latencyMs: obj.latencyMs ?? null,
            error: obj.error ?? (obj.latencyMs == null ? '超时' : undefined),
          };
        }
      }
    }
    return result;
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

  parseRawNodeYaml(rawYaml: string): Promise<ProxyNode[]> {
    return invoke<ProxyNode[]>('parse_raw_node_yaml', { rawYaml });
  },

  updateSettings(settings: DesktopSettings): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('update_settings', { settings });
  },

  resetLanToken(): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('reset_lan_token');
  },

  async detectMihomoController(currentSettings?: DesktopSettings): Promise<{
    snapshot?: PoolSnapshot;
    apiUrl?: string;
    secret?: string;
  }> {
    const raw = await invoke<unknown>('detect_mihomo_controller');
    if (isPoolSnapshot(raw)) {
      return {
        snapshot: raw,
        apiUrl: raw.settings.mihomoApiUrl,
        secret: raw.settings.mihomoSecret,
      };
    }
    const obj = raw as {
      snapshot?: PoolSnapshot;
      apiUrl?: string;
      secret?: string;
      mihomoApiUrl?: string;
      mihomoSecret?: string;
    };
    const apiUrl = obj?.apiUrl ?? obj?.mihomoApiUrl ?? '';
    const secret = obj?.secret ?? obj?.mihomoSecret ?? '';
    if (obj?.snapshot) {
      return { snapshot: obj.snapshot, apiUrl, secret };
    }
    if (apiUrl && currentSettings) {
      const nextSettings: DesktopSettings = {
        ...currentSettings,
        mihomoApiUrl: apiUrl,
        mihomoSecret: secret,
      };
      const updated = await invoke<PoolSnapshot>('update_settings', {
        settings: nextSettings,
      });
      return { snapshot: updated, apiUrl, secret };
    }
    return { apiUrl, secret };
  },

  async reloadMihomoConfig(): Promise<number> {
    const raw = await invoke<unknown>('reload_mihomo_config');
    if (typeof raw === 'number') {
      return raw;
    }
    if (raw && typeof raw === 'object' && 'elapsedMs' in raw) {
      return Number((raw as { elapsedMs: number }).elapsedMs) || 0;
    }
    return 0;
  },

  exportBackupBase64(): Promise<string> {
    return invoke<string>('export_backup_base64');
  },

  importBackupBase64(dataB64: string, merge: boolean): Promise<PoolSnapshot> {
    return invoke<PoolSnapshot>('import_backup_base64', { dataB64, merge });
  },

  isPortableMode(): Promise<boolean> {
    return invoke<boolean>('is_portable_mode');
  },

  openDataDir: () => invoke<void>('open_data_dir'),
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
