pub mod engine;
pub mod models;
pub mod network;
pub mod speedtest;
pub mod storage;
pub mod sub_server;
pub mod sync;
pub mod uri_parser;
pub mod yaml_codec;

use crate::models::{
    DesktopSettings, DonorSelection, GlobalPoolNode, NodeSource, NodeSubscription, PoolSnapshot,
    ProxyGroupEntry, ProxyNode, SplitProfile,
};
use crate::speedtest::SpeedtestController;
use crate::storage::StorageManager;
use crate::sub_server::{ResolvedSubscription, SubServerController, SubscriptionProvider};
use crate::sync::{
    ConfigBoxSyncBundle, SyncApplyResponse, SyncBundleSummary, SyncController,
    SyncDirectSendResult, SyncFlowSession, SyncFlowStatus, SyncImportSummary, SyncInboxItem,
    SyncOverview, SyncPingInfo, SyncRelayStatus,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposeDonorInput {
    pub donor_profile_id: String,
    #[serde(default)]
    pub selected_group_names: Vec<String>,
    #[serde(default)]
    pub selected_rule_ids: Vec<String>,
}

#[derive(Debug, Default)]
pub struct ProfileCache {
    pub profiles_by_id: HashMap<String, SplitProfile>,
    ordered_ids: Vec<String>,
    settings: DesktopSettings,
    last_written_active_yaml: Option<(String, String)>,
}

struct RuntimeStore {
    storage: StorageManager,
    cache: ProfileCache,
}

impl RuntimeStore {
    fn from_storage(storage: StorageManager) -> Self {
        let mut store = Self {
            storage,
            cache: ProfileCache::default(),
        };
        store.reload_from_disk();
        if store.cache.ordered_ids.is_empty() {
            let starter = engine::create_blank_profile("默认配置", true);
            if let Ok(saved) = store.save_profile(&starter) {
                let mut settings = store.cache.settings.clone();
                settings.active_profile_id = saved.meta.id.clone();
                let _ = store.save_settings(&settings);
            }
        }
        let active_opt = if !store.cache.settings.active_profile_id.is_empty() {
            store
                .cache
                .profiles_by_id
                .get(&store.cache.settings.active_profile_id)
                .cloned()
        } else {
            store
                .cache
                .ordered_ids
                .first()
                .and_then(|id| store.cache.profiles_by_id.get(id))
                .cloned()
        };
        if let Some(active) = active_opt {
            let compiled = engine::compile_config(&active);
            store.sync_runtime_active_yaml(&active.meta.id, &compiled);
        }
        store
    }

    fn rebuild_ordered_ids(&mut self) {
        let mut ids_with_ts: Vec<(String, i64)> = self
            .cache
            .profiles_by_id
            .iter()
            .map(|(id, p)| (id.clone(), p.meta.updated_at))
            .collect();
        ids_with_ts.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        self.cache.ordered_ids = ids_with_ts.into_iter().map(|(id, _)| id).collect();
    }

    fn reload_from_disk(&mut self) {
        let settings = self.storage.load_settings();
        let all_profiles = self.storage.load_all_profiles();
        self.cache.profiles_by_id.clear();
        self.cache.ordered_ids.clear();
        for p in all_profiles {
            self.cache.ordered_ids.push(p.meta.id.clone());
            self.cache.profiles_by_id.insert(p.meta.id.clone(), p);
        }
        self.rebuild_ordered_ids();
        self.cache.settings = settings;
        self.cache.last_written_active_yaml = None;
    }

    fn load_settings(&self) -> DesktopSettings {
        self.cache.settings.clone()
    }

    fn save_settings(&mut self, settings: &DesktopSettings) -> Result<(), String> {
        self.storage.save_settings(settings)?;
        self.cache.settings = settings.clone();
        Ok(())
    }

    fn list_profiles(&self) -> Vec<crate::models::ProfileMeta> {
        self.cache
            .ordered_ids
            .iter()
            .filter_map(|id| self.cache.profiles_by_id.get(id).map(|p| p.meta.clone()))
            .collect()
    }

    fn load_profile(&self, profile_id: &str) -> Option<SplitProfile> {
        self.cache.profiles_by_id.get(profile_id).cloned()
    }

    fn load_all_profiles(&self) -> Vec<SplitProfile> {
        self.cache
            .ordered_ids
            .iter()
            .filter_map(|id| self.cache.profiles_by_id.get(id).cloned())
            .collect()
    }

    fn save_profile(&mut self, profile: &SplitProfile) -> Result<SplitProfile, String> {
        let prev = self.cache.profiles_by_id.get(&profile.meta.id);
        let saved = self.storage.save_profile_diff(prev, profile)?;
        self.cache
            .profiles_by_id
            .insert(saved.meta.id.clone(), saved.clone());
        self.rebuild_ordered_ids();
        Ok(saved)
    }

    fn delete_profile(&mut self, profile_id: &str) -> Result<(), String> {
        self.storage.delete_profile(profile_id)?;
        self.cache.profiles_by_id.remove(profile_id);
        self.cache.ordered_ids.retain(|id| id != profile_id);
        if self
            .cache
            .last_written_active_yaml
            .as_ref()
            .is_some_and(|(id, _)| id == profile_id)
        {
            self.cache.last_written_active_yaml = None;
        }
        Ok(())
    }

    fn sync_runtime_active_yaml(&mut self, active_id: &str, compiled_yaml: &str) {
        if compiled_yaml.is_empty() {
            return;
        }
        if self
            .cache
            .last_written_active_yaml
            .as_ref()
            .is_some_and(|(id, yaml)| id == active_id && yaml == compiled_yaml)
        {
            return;
        }
        let runtime_yaml_path = self.storage.runtime_yaml_path();
        if std::fs::read_to_string(&runtime_yaml_path).ok().as_deref() == Some(compiled_yaml) {
            self.cache.last_written_active_yaml =
                Some((active_id.to_string(), compiled_yaml.to_string()));
            return;
        }
        if crate::storage::write_text_atomic(&runtime_yaml_path, compiled_yaml).is_ok() {
            self.cache.last_written_active_yaml =
                Some((active_id.to_string(), compiled_yaml.to_string()));
        }
    }
}

pub struct AppRuntime {
    store: Mutex<RuntimeStore>,
    sub_server: SubServerController,
    speedtest: SpeedtestController,
    sync: SyncController,
}

impl Default for AppRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl AppRuntime {
    pub fn new() -> Self {
        Self::with_storage(StorageManager::new())
    }

    pub fn with_storage(storage: StorageManager) -> Self {
        Self {
            store: Mutex::new(RuntimeStore::from_storage(storage)),
            sub_server: SubServerController::new(),
            speedtest: SpeedtestController::new(),
            sync: SyncController::new(),
        }
    }

    pub fn export_sync_bundle(&self, scope: &str) -> Result<(String, SyncBundleSummary), String> {
        let guard = self
            .store
            .lock()
            .map_err(|_| "存储状态锁异常".to_string())?;
        let settings = guard.load_settings();
        let all_profiles = guard.load_all_profiles();
        let profiles = if scope.trim().eq_ignore_ascii_case("active") {
            let active = if !settings.active_profile_id.is_empty() {
                guard.load_profile(&settings.active_profile_id)
            } else {
                all_profiles.first().cloned()
            }
            .ok_or_else(|| "当前无可用配置".to_string())?;
            vec![active]
        } else {
            if all_profiles.is_empty() {
                return Err("当前无可用配置".to_string());
            }
            all_profiles
        };

        let exported_at = crate::sync::now_rfc3339_utc();
        let profile_names: Vec<String> = profiles.iter().map(|p| p.meta.name.clone()).collect();
        let active_id = if !settings.active_profile_id.is_empty()
            && profiles
                .iter()
                .any(|p| p.meta.id == settings.active_profile_id)
        {
            settings.active_profile_id.clone()
        } else {
            profiles
                .first()
                .map(|p| p.meta.id.clone())
                .unwrap_or_default()
        };

        let bundle = ConfigBoxSyncBundle {
            schema_version: 1,
            exported_at: exported_at.clone(),
            source_platform: crate::sync::current_sync_platform().to_string(),
            source_device: String::new(),
            active_profile_id: active_id,
            profiles,
        };
        let bundle_json = serde_json::to_string(&bundle)
            .map_err(|e| format!("编码同步数据失败: {e}"))?;
        let summary = SyncBundleSummary {
            profile_count: profile_names.len(),
            profile_names,
            exported_at,
            source_device: String::new(),
        };
        Ok((bundle_json, summary))
    }

    pub fn import_sync_bundle(&self, bundle_json: &str, mode: &str) -> Result<SyncImportSummary, String> {
        let bundle = crate::sync::decode_sync_bundle(bundle_json)?;
        let clean_mode = if mode.trim().eq_ignore_ascii_case("overwrite") {
            "overwrite"
        } else {
            "merge"
        };
        let incoming = crate::sync::sanitize_incoming_profiles(bundle.profiles);
        if incoming.is_empty() {
            return Err("同步配置内容为空".to_string());
        }

        let mut guard = self
            .store
            .lock()
            .map_err(|_| "存储状态锁异常".to_string())?;

        let mut profiles_added = 0usize;
        let mut profiles_updated = 0usize;
        let incoming_ids: HashSet<String> = incoming.iter().map(|p| p.meta.id.clone()).collect();

        if clean_mode == "overwrite" {
            let existing_ids: Vec<String> = guard
                .cache
                .profiles_by_id
                .keys()
                .cloned()
                .collect();
            for p in &incoming {
                if guard.cache.profiles_by_id.contains_key(&p.meta.id) {
                    profiles_updated += 1;
                } else {
                    profiles_added += 1;
                }
                guard.save_profile(p)?;
            }
            for old_id in existing_ids {
                if !incoming_ids.contains(&old_id) {
                    let _ = guard.delete_profile(&old_id);
                }
            }
            let mut settings = guard.load_settings();
            if incoming_ids.contains(&bundle.active_profile_id) {
                settings.active_profile_id = bundle.active_profile_id.clone();
            } else if let Some(first) = incoming.first() {
                settings.active_profile_id = first.meta.id.clone();
            }
            let _ = guard.save_settings(&settings);
        } else {
            for p in &incoming {
                if guard.cache.profiles_by_id.contains_key(&p.meta.id) {
                    profiles_updated += 1;
                } else {
                    profiles_added += 1;
                }
                guard.save_profile(p)?;
            }
            let mut settings = guard.load_settings();
            if settings.active_profile_id.is_empty()
                || !guard
                    .cache
                    .profiles_by_id
                    .contains_key(&settings.active_profile_id)
            {
                if incoming_ids.contains(&bundle.active_profile_id) {
                    settings.active_profile_id = bundle.active_profile_id.clone();
                } else if let Some(first) = incoming.first() {
                    settings.active_profile_id = first.meta.id.clone();
                }
                let _ = guard.save_settings(&settings);
            }
        }

        let total_profiles = guard.cache.profiles_by_id.len();
        Ok(SyncImportSummary {
            mode: clean_mode.to_string(),
            profiles_added,
            profiles_updated,
            total_profiles,
        })
    }

    pub fn reload_from_disk(&self) -> Result<(), String> {
        let mut guard = self
            .store
            .lock()
            .map_err(|_| "存储状态锁异常".to_string())?;
        guard.reload_from_disk();
        Ok(())
    }

    pub fn data_dir_path(&self) -> std::path::PathBuf {
        self.store
            .lock()
            .map(|s| s.storage.data_root().to_path_buf())
            .unwrap_or_else(|_| std::path::PathBuf::from("./BoxConfig"))
    }

    pub fn settings_snapshot(&self) -> DesktopSettings {
        self.store
            .lock()
            .map(|s| s.load_settings())
            .unwrap_or_default()
    }

    pub fn update_bound_sub_port(&self, port: u16) -> Result<(), String> {
        if port == 0 {
            return Ok(());
        }
        let mut guard = self
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let mut settings = guard.load_settings();
        if settings.sub_port != port {
            settings.sub_port = port;
            guard.save_settings(&settings)?;
        }
        Ok(())
    }

    pub fn update_single_node(
        &self,
        profile_id: &str,
        node: ProxyNode,
    ) -> Result<PoolSnapshot, String> {
        {
            let mut guard = self
                .store
                .lock()
                .map_err(|_| "存储锁异常".to_string())?;
            let mut profile = guard
                .load_profile(profile_id)
                .ok_or_else(|| "目标配置不存在".to_string())?;
            if let Some(slot) = profile
                .proxies
                .iter_mut()
                .find(|n| n.id == node.id || n.name == node.name)
            {
                *slot = node;
            } else {
                profile.proxies.push(node);
            }
            guard.save_profile(&profile)?;
        }
        self.build_snapshot()
    }

    pub fn update_single_group(
        &self,
        profile_id: &str,
        group: ProxyGroupEntry,
    ) -> Result<PoolSnapshot, String> {
        {
            let mut guard = self
                .store
                .lock()
                .map_err(|_| "存储锁异常".to_string())?;
            let mut profile = guard
                .load_profile(profile_id)
                .ok_or_else(|| "目标配置不存在".to_string())?;
            if let Some(slot) = profile
                .proxy_groups
                .iter_mut()
                .find(|g| g.id == group.id || g.name == group.name)
            {
                *slot = group;
            } else {
                profile.proxy_groups.push(group);
            }
            guard.save_profile(&profile)?;
        }
        self.build_snapshot()
    }

    pub fn build_snapshot(&self) -> Result<PoolSnapshot, String> {
        let mut guard = self
            .store
            .lock()
            .map_err(|_| "存储状态锁异常".to_string())?;

        let data_dir = guard.storage.data_dir_string();
        let mut settings = guard.load_settings();
        let all_profiles = guard.load_all_profiles();
        let profiles = all_profiles
            .iter()
            .map(|p| p.meta.clone())
            .collect::<Vec<_>>();
        let global_node_pool = engine::build_global_node_pool(&all_profiles);

        let mut active_profile = if !settings.active_profile_id.is_empty() {
            guard.load_profile(&settings.active_profile_id)
        } else {
            None
        };

        if active_profile.is_none() {
            if let Some(first) = all_profiles.first() {
                active_profile = Some(first.clone());
                settings.active_profile_id = first.meta.id.clone();
                let _ = guard.save_settings(&settings);
            } else if !settings.active_profile_id.is_empty() {
                settings.active_profile_id.clear();
                let _ = guard.save_settings(&settings);
            }
        }

        let compiled_yaml = active_profile
            .as_ref()
            .map(engine::compile_config)
            .unwrap_or_default();

        if let Some(ref active) = active_profile {
            guard.sync_runtime_active_yaml(&active.meta.id, &compiled_yaml);
        }

        drop(guard);

        let sub_server_running = self.sub_server.is_running();
        let sub_port = if sub_server_running {
            self.sub_server.bound_port()
        } else {
            settings.sub_port
        };

        Ok(PoolSnapshot {
            profiles,
            all_profiles,
            global_node_pool,
            active_profile,
            compiled_yaml,
            settings,
            sub_server_running,
            sub_port,
            data_dir,
        })
    }
}

impl SubscriptionProvider for AppRuntime {
    fn resolve_active(&self) -> Option<ResolvedSubscription> {
        let guard = self.store.lock().ok()?;
        let settings = guard.load_settings();
        let profile = if !settings.active_profile_id.is_empty() {
            guard
                .load_profile(&settings.active_profile_id)
                .or_else(|| guard.load_all_profiles().into_iter().next())
        } else {
            guard.load_all_profiles().into_iter().next()
        }?;

        let yaml_content = engine::compile_config(&profile);
        Some(ResolvedSubscription {
            profile_name: profile.meta.name.clone(),
            yaml_content,
            subscription_userinfo: profile.meta.subscription_userinfo.clone(),
        })
    }

    fn resolve_by_key(&self, raw_key: &str) -> Option<ResolvedSubscription> {
        let key = raw_key.trim();
        let stem = key
            .strip_suffix(".yaml")
            .or_else(|| key.strip_suffix(".yml"))
            .unwrap_or(key);

        let guard = self.store.lock().ok()?;
        if let Some(direct) = guard.load_profile(stem) {
            let yaml_content = engine::compile_config(&direct);
            return Some(ResolvedSubscription {
                profile_name: direct.meta.name.clone(),
                yaml_content,
                subscription_userinfo: direct.meta.subscription_userinfo.clone(),
            });
        }

        let all = guard.load_all_profiles();
        let matched = all.into_iter().find(|p| {
            p.meta.id == key
                || p.meta.id == stem
                || (!p.meta.alias.trim().is_empty()
                    && (p.meta.alias.eq_ignore_ascii_case(key)
                        || p.meta.alias.eq_ignore_ascii_case(stem)))
                || p.meta.name == key
                || p.meta.name == stem
        })?;

        let yaml_content = engine::compile_config(&matched);
        Some(ResolvedSubscription {
            profile_name: matched.meta.name.clone(),
            yaml_content,
            subscription_userinfo: matched.meta.subscription_userinfo.clone(),
        })
    }
}

fn short_id() -> String {
    Uuid::new_v4().simple().to_string()[..8].to_string()
}

pub fn encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => {
                use std::fmt::Write as _;
                let _ = write!(out, "%{byte:02X}");
            }
        }
    }
    out
}

pub fn build_clash_import_scheme_url(sub_url: &str) -> Result<String, String> {
    let trimmed = sub_url.trim();
    if trimmed.is_empty() {
        return Err("订阅链接为空".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "无效的订阅链接".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("订阅链接必须以 http:// 或 https:// 开头".to_string());
    }
    let encoded = encode_uri_component(trimmed);
    Ok(format!("clash://install-config?url={encoded}"))
}

fn get_or_create_active_locked(guard: &mut RuntimeStore) -> Result<SplitProfile, String> {
    let mut settings = guard.load_settings();
    if !settings.active_profile_id.is_empty() {
        if let Some(p) = guard.load_profile(&settings.active_profile_id) {
            return Ok(p);
        }
    }
    if let Some(first) = guard.load_all_profiles().into_iter().next() {
        settings.active_profile_id = first.meta.id.clone();
        let _ = guard.save_settings(&settings);
        return Ok(first);
    }
    let blank = engine::create_blank_profile("默认配置", true);
    let saved = guard.save_profile(&blank)?;
    settings.active_profile_id = saved.meta.id.clone();
    let _ = guard.save_settings(&settings);
    Ok(saved)
}

fn remove_member_from_groups(
    groups: &[ProxyGroupEntry],
    removed_name: &str,
) -> Vec<ProxyGroupEntry> {
    groups
        .iter()
        .map(|g| {
            if g.proxies.iter().any(|m| m == removed_name) {
                let pruned: Vec<String> = g
                    .proxies
                    .iter()
                    .filter(|m| m.as_str() != removed_name)
                    .cloned()
                    .collect();
                engine::build_proxy_group(
                    Some(g.id.clone()),
                    &g.name,
                    &g.group_type,
                    pruned,
                    g.url.clone(),
                    g.interval,
                    Some(&g.raw_yaml),
                    g.enabled,
                )
            } else {
                g.clone()
            }
        })
        .collect()
}

fn open_directory_in_os(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("创建配置目录失败: {e}"))?;
    let clean_dir = std::fs::canonicalize(dir)
        .map(crate::storage::strip_windows_verbatim)
        .unwrap_or_else(|_| crate::storage::strip_windows_verbatim(dir.to_path_buf()));

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        Command::new("explorer")
            .arg(&clean_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("打开配置目录失败: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&clean_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("打开配置目录失败: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&clean_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("打开配置目录失败: {e}"))?;
        return Ok(());
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = clean_dir;
        Err("当前系统不支持自动打开目录".to_string())
    }
}

// ============================================================================
// Tauri v2 IPC Commands (25 clean handlers matching Android ConfigBox + Clash sync)
// ============================================================================

#[tauri::command]
async fn get_snapshot(state: State<'_, Arc<AppRuntime>>) -> Result<PoolSnapshot, String> {
    let settings = state.settings_snapshot();
    if settings.sub_running {
        if let Ok(bound_port) = state
            .sub_server
            .start_or_restart(settings.sub_port, state.inner().clone())
            .await
        {
            if bound_port != settings.sub_port {
                let _ = state.update_bound_sub_port(bound_port);
            }
        }
    } else if state.sub_server.is_running() {
        state.sub_server.stop().await;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn select_profile(
    state: State<'_, Arc<AppRuntime>>,
    profile_id: String,
) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        if guard.load_profile(&profile_id).is_none() {
            return Err("目标配置不存在".to_string());
        }
        let mut settings = guard.load_settings();
        settings.active_profile_id = profile_id;
        guard.save_settings(&settings)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn create_blank_profile(
    state: State<'_, Arc<AppRuntime>>,
    name: String,
    with_starter: Option<bool>,
) -> Result<PoolSnapshot, String> {
    let clean_name = if name.trim().is_empty() {
        "自建配置"
    } else {
        name.trim()
    };
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let blank = engine::create_blank_profile(clean_name, with_starter.unwrap_or(true));
        let saved = guard.save_profile(&blank)?;
        let mut settings = guard.load_settings();
        settings.active_profile_id = saved.meta.id;
        guard.save_settings(&settings)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn import_yaml(
    state: State<'_, Arc<AppRuntime>>,
    name: String,
    raw_yaml: String,
) -> Result<PoolSnapshot, String> {
    let clean_name = if name.trim().is_empty() {
        "导入配置"
    } else {
        name.trim()
    };
    let split = engine::split_config(&raw_yaml, clean_name, "")?;
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let saved = guard.save_profile(&split)?;
        let mut settings = guard.load_settings();
        settings.active_profile_id = saved.meta.id;
        guard.save_settings(&settings)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn import_url(
    state: State<'_, Arc<AppRuntime>>,
    url: String,
    name: Option<String>,
) -> Result<PoolSnapshot, String> {
    let clean_url = url.trim().to_string();
    let (raw_body, userinfo_opt) = network::fetch_subscription(&clean_url).await?;

    let derived_name = name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| {
            url::Url::parse(&clean_url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.to_string()))
        })
        .unwrap_or_else(|| "订阅配置".to_string());

    let mut split = engine::split_config(&raw_body, &derived_name, &clean_url)?;
    if let Some(ui) = userinfo_opt {
        split.meta.subscription_userinfo = ui;
    }

    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let saved = guard.save_profile(&split)?;
        let mut settings = guard.load_settings();
        settings.active_profile_id = saved.meta.id;
        guard.save_settings(&settings)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn rename_profile(
    state: State<'_, Arc<AppRuntime>>,
    profile_id: String,
    new_name: String,
    alias: Option<String>,
) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let mut profile = guard
            .load_profile(&profile_id)
            .ok_or_else(|| "未找到目标配置".to_string())?;
        if !new_name.trim().is_empty() {
            profile.meta.name = new_name.trim().to_string();
        }
        if let Some(a) = alias {
            let clean_alias = a
                .trim()
                .trim_end_matches(".yaml")
                .trim_end_matches(".yml")
                .to_string();
            profile.meta.alias = clean_alias;
        }
        guard.save_profile(&profile)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn delete_profile(
    state: State<'_, Arc<AppRuntime>>,
    profile_id: String,
) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        guard.delete_profile(&profile_id)?;

        let mut settings = guard.load_settings();
        if settings.active_profile_id == profile_id {
            let remaining = guard.list_profiles();
            settings.active_profile_id = remaining
                .first()
                .map(|m| m.id.clone())
                .unwrap_or_default();
            guard.save_settings(&settings)?;
        }
    }
    state.build_snapshot()
}

#[tauri::command]
async fn refresh_profile_subscription(
    state: State<'_, Arc<AppRuntime>>,
    profile_id: String,
) -> Result<PoolSnapshot, String> {
    let target = {
        let guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        guard
            .load_profile(&profile_id)
            .ok_or_else(|| "配置不存在".to_string())?
    };

    if target.meta.subscription_url.trim().is_empty() {
        return Err("该配置未绑定订阅链接".to_string());
    }

    let (fresh_raw, userinfo_opt) =
        network::fetch_subscription(&target.meta.subscription_url).await?;
    let mut refreshed = engine::refresh_subscription_nodes(&target, &fresh_raw)?;
    if let Some(ui) = userinfo_opt {
        refreshed.meta.subscription_userinfo = ui;
    }

    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        guard.save_profile(&refreshed)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn compose_profile(
    state: State<'_, Arc<AppRuntime>>,
    name: String,
    base_profile_id: String,
    include_base_groups: bool,
    include_base_rules: bool,
    donors: Vec<ComposeDonorInput>,
    selected_pool_keys: Vec<String>,
    auto_populate_groups: Vec<String>,
) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let all = guard.load_all_profiles();
        let by_id: HashMap<String, SplitProfile> =
            all.iter().map(|p| (p.meta.id.clone(), p.clone())).collect();

        let base = by_id
            .get(&base_profile_id)
            .ok_or_else(|| "未找到基底配置".to_string())?;

        let mut donor_selections: Vec<DonorSelection> = Vec::new();
        for d in donors {
            if d.donor_profile_id == base_profile_id {
                continue;
            }
            if let Some(donor_prof) = by_id.get(&d.donor_profile_id) {
                let g_set: HashSet<String> = d.selected_group_names.into_iter().collect();
                let r_set: HashSet<String> = d.selected_rule_ids.into_iter().collect();
                if !g_set.is_empty() || !r_set.is_empty() {
                    donor_selections.push(DonorSelection {
                        donor_profile: donor_prof.clone(),
                        selected_group_names: g_set,
                        selected_rule_ids: r_set,
                    });
                }
            }
        }

        let pool = engine::build_global_node_pool(&all);
        let mut pool_by_key: HashMap<String, &GlobalPoolNode> =
            HashMap::with_capacity(pool.len() * 2);
        for e in &pool {
            pool_by_key.insert(e.key.clone(), e);
            pool_by_key
                .entry(format!("{}::{}", e.origin_profile_id, e.node.name))
                .or_insert(e);
        }

        let mut picked_nodes: Vec<GlobalPoolNode> = Vec::new();
        let mut seen_keys: HashSet<String> = HashSet::new();
        for k in &selected_pool_keys {
            if seen_keys.insert(k.clone()) {
                if let Some(entry) = pool_by_key.get(k.as_str()) {
                    picked_nodes.push((*entry).clone());
                }
            }
        }

        let populate_set: HashSet<String> = auto_populate_groups.into_iter().collect();
        let clean_name = if name.trim().is_empty() {
            "撮合配置"
        } else {
            name.trim()
        };

        let composed = engine::compose_custom_profile(
            clean_name,
            base,
            include_base_groups,
            include_base_rules,
            &donor_selections,
            &picked_nodes,
            &populate_set,
        );

        let saved = guard.save_profile(&composed)?;
        let mut settings = guard.load_settings();
        settings.active_profile_id = saved.meta.id;
        guard.save_settings(&settings)?;
    }

    state.build_snapshot()
}

#[tauri::command]
async fn mixin_from_donor(
    state: State<'_, Arc<AppRuntime>>,
    donor_profile_id: String,
    group_names: Vec<String>,
    rule_ids: Vec<String>,
    populate_nodes: bool,
) -> Result<PoolSnapshot, String> {
    if group_names.is_empty() && rule_ids.is_empty() {
        return state.build_snapshot();
    }
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let active = get_or_create_active_locked(&mut guard)?;
        if active.meta.id == donor_profile_id {
            return Err("来源配置不能与当前配置相同".to_string());
        }
        let donor = guard
            .load_profile(&donor_profile_id)
            .ok_or_else(|| "来源配置不存在".to_string())?;

        let g_set: HashSet<String> = group_names.into_iter().collect();
        let r_set: HashSet<String> = rule_ids.into_iter().collect();

        let (updated, _, _, _) =
            engine::mixin_from_donor(&active, &donor, &g_set, &r_set, populate_nodes);
        guard.save_profile(&updated)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn sync_profile_from_pool(
    state: State<'_, Arc<AppRuntime>>,
    profile_id: Option<String>,
) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let all = guard.load_all_profiles();
        let settings = guard.load_settings();
        let target_id = profile_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| settings.active_profile_id.clone());

        let target = all
            .iter()
            .find(|p| p.meta.id == target_id)
            .cloned()
            .ok_or_else(|| "未找到目标配置".to_string())?;

        let pool = engine::build_global_node_pool(&all);
        let (synced, _) = engine::sync_nodes_from_pool(&target, &pool);
        guard.save_profile(&synced)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn save_active_profile(
    state: State<'_, Arc<AppRuntime>>,
    profile: SplitProfile,
    description: Option<String>,
) -> Result<PoolSnapshot, String> {
    let _ = description;
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let saved = guard.save_profile(&profile)?;
        let mut settings = guard.load_settings();
        if settings.active_profile_id != saved.meta.id {
            settings.active_profile_id = saved.meta.id;
            guard.save_settings(&settings)?;
        }
    }
    state.build_snapshot()
}

#[tauri::command]
async fn add_nodes_from_pool(
    state: State<'_, Arc<AppRuntime>>,
    pool_keys: Vec<String>,
    target_profile_id: String,
    target_groups: Vec<String>,
) -> Result<PoolSnapshot, String> {
    if pool_keys.is_empty() {
        return state.build_snapshot();
    }
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let all = guard.load_all_profiles();
        let pool = engine::build_global_node_pool(&all);
        let mut pool_by_key: HashMap<String, &GlobalPoolNode> =
            HashMap::with_capacity(pool.len() * 2);
        for e in &pool {
            pool_by_key.insert(e.key.clone(), e);
            pool_by_key
                .entry(format!("{}::{}", e.origin_profile_id, e.node.name))
                .or_insert(e);
        }

        let picked: Vec<GlobalPoolNode> = pool_keys
            .iter()
            .filter_map(|k| pool_by_key.get(k.as_str()).map(|e| (*e).clone()))
            .collect();
        if picked.is_empty() {
            return Err("未找到选中的节点池节点".to_string());
        }

        let before = if !target_profile_id.trim().is_empty() {
            guard
                .load_profile(target_profile_id.trim())
                .ok_or_else(|| "目标配置不存在".to_string())?
        } else {
            get_or_create_active_locked(&mut guard)?
        };

        let mut current = before;
        for entry in picked.into_iter().rev() {
            let mut node_with_origin = entry.node;
            node_with_origin.origin_profile_id = Some(entry.origin_profile_id);
            node_with_origin.origin_profile_name = Some(entry.origin_profile_name);
            let (next_prof, _) =
                engine::copy_node_to_profile(&current, &node_with_origin, &target_groups);
            current = next_prof;
        }

        guard.save_profile(&current)?;
    }
    state.build_snapshot()
}

fn node_matches_keys(node: &ProxyNode, keys: &HashSet<&str>) -> bool {
    keys.contains(node.id.as_str())
        || keys.contains(node.name.as_str())
        || keys.contains(node.name.trim())
}

#[tauri::command]
async fn transfer_nodes(
    state: State<'_, Arc<AppRuntime>>,
    node_ids: Vec<String>,
    target_profile_id: String,
    move_nodes: bool,
    target_groups: Vec<String>,
) -> Result<PoolSnapshot, String> {
    if node_ids.is_empty() {
        return state.build_snapshot();
    }
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let active_before = get_or_create_active_locked(&mut guard)?;
        if active_before.meta.id == target_profile_id {
            return Err("目标配置不能与当前配置相同".to_string());
        }
        let target_before = guard
            .load_profile(&target_profile_id)
            .ok_or_else(|| "目标配置不存在".to_string())?;

        let id_set: HashSet<&str> = node_ids
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        let selected: Vec<ProxyNode> = active_before
            .proxies
            .iter()
            .filter(|n| node_matches_keys(n, &id_set))
            .cloned()
            .collect();

        if selected.is_empty() {
            return Err("未选中有效节点".to_string());
        }

        let mut updated_target = target_before;
        for mut node in selected.iter().rev().cloned() {
            if node.origin_profile_id.is_none() {
                node.origin_profile_id = Some(active_before.meta.id.clone());
                node.origin_profile_name = Some(active_before.meta.name.clone());
            }
            let (next_t, _) =
                engine::copy_node_to_profile(&updated_target, &node, &target_groups);
            updated_target = next_t;
        }
        guard.save_profile(&updated_target)?;

        if move_nodes {
            let removed_names: HashSet<String> =
                selected.iter().map(|n| n.name.clone()).collect();
            let remaining_proxies: Vec<ProxyNode> = active_before
                .proxies
                .iter()
                .filter(|n| !node_matches_keys(n, &id_set))
                .map(|n| {
                    if let Some(dp) = n.dialer_proxy.as_deref() {
                        if removed_names.contains(dp) {
                            return engine::update_node_basic_fields(
                                n, &n.name, &n.server, n.port, n.udp, None,
                            );
                        }
                    }
                    n.clone()
                })
                .collect();

            let mut cleaned_groups = active_before.proxy_groups.clone();
            for rname in &removed_names {
                cleaned_groups = remove_member_from_groups(&cleaned_groups, rname);
            }

            let mut updated_subs = active_before.node_subscriptions.clone();
            for sub in &mut updated_subs {
                sub.node_count = remaining_proxies
                    .iter()
                    .filter(|n| n.subscription_id.as_deref() == Some(sub.id.as_str()))
                    .count();
            }

            let mut next_active = active_before;
            next_active.proxies = remaining_proxies;
            next_active.proxy_groups = cleaned_groups;
            next_active.node_subscriptions = updated_subs;

            guard.save_profile(&next_active)?;
        }
    }
    state.build_snapshot()
}

#[tauri::command]
async fn upsert_node_subscription(
    state: State<'_, Arc<AppRuntime>>,
    mut sub: NodeSubscription,
    fetch_now: Option<bool>,
) -> Result<PoolSnapshot, String> {
    let clean_url = sub.url.trim().to_string();
    if clean_url.is_empty() {
        return Err("请输入订阅链接".to_string());
    }
    sub.url = clean_url.clone();
    if sub.id.trim().is_empty() {
        sub.id = short_id();
    }
    if sub.name.trim().is_empty() {
        sub.name = "节点订阅".to_string();
    }

    let should_fetch = fetch_now.unwrap_or(true);
    let fetched = if should_fetch {
        Some(network::fetch_subscription(&clean_url).await?)
    } else {
        None
    };

    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let before = get_or_create_active_locked(&mut guard)?;

        let updated = if let Some((raw_content, userinfo_opt)) = fetched {
            if let Some(ui) = userinfo_opt {
                sub.userinfo = ui;
            }
            sub.last_updated_at = storage::now_millis();
            let (mut applied, _, _, _) =
                engine::apply_node_subscription(&before, &sub, &raw_content)?;
            for s in &mut applied.node_subscriptions {
                if s.id == sub.id && !sub.userinfo.is_empty() {
                    s.userinfo = sub.userinfo.clone();
                }
            }
            applied
        } else {
            let mut copy = before;
            if let Some(existing) = copy.node_subscriptions.iter_mut().find(|s| s.id == sub.id) {
                *existing = sub;
            } else {
                copy.node_subscriptions.push(sub);
            }
            copy
        };

        guard.save_profile(&updated)?;
    }

    state.build_snapshot()
}

#[tauri::command]
async fn refresh_node_subscription(
    state: State<'_, Arc<AppRuntime>>,
    sub_id: String,
) -> Result<PoolSnapshot, String> {
    let (before, mut sub) = {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let active = get_or_create_active_locked(&mut guard)?;
        if let Some(found) = active
            .node_subscriptions
            .iter()
            .find(|s| s.id == sub_id)
            .cloned()
        {
            (active, found)
        } else {
            let all = guard.load_all_profiles();
            all.into_iter()
                .find_map(|p| {
                    let s = p.node_subscriptions.iter().find(|x| x.id == sub_id)?.clone();
                    Some((p, s))
                })
                .ok_or_else(|| "未找到该节点订阅".to_string())?
        }
    };

    let (raw_content, userinfo_opt) = network::fetch_subscription(&sub.url).await?;
    if let Some(ui) = userinfo_opt {
        sub.userinfo = ui;
    }
    sub.last_updated_at = storage::now_millis();

    let (mut updated, _, _, _) = engine::apply_node_subscription(&before, &sub, &raw_content)?;
    for s in &mut updated.node_subscriptions {
        if s.id == sub.id && !sub.userinfo.is_empty() {
            s.userinfo = sub.userinfo.clone();
        }
    }

    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        guard.save_profile(&updated)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn refresh_all_node_subscriptions(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<PoolSnapshot, String> {
    let before = {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        get_or_create_active_locked(&mut guard)?
    };

    if before.node_subscriptions.is_empty() {
        if !before.meta.subscription_url.trim().is_empty() {
            return refresh_profile_subscription(state, before.meta.id).await;
        }
        return state.build_snapshot();
    }

    let mut current = before.clone();
    for mut sub in before.node_subscriptions {
        if let Ok((raw_content, userinfo_opt)) = network::fetch_subscription(&sub.url).await {
            if let Some(ui) = userinfo_opt {
                sub.userinfo = ui;
            }
            sub.last_updated_at = storage::now_millis();
            if let Ok((mut next_prof, _, _, _)) =
                engine::apply_node_subscription(&current, &sub, &raw_content)
            {
                for s in &mut next_prof.node_subscriptions {
                    if s.id == sub.id && !sub.userinfo.is_empty() {
                        s.userinfo = sub.userinfo.clone();
                    }
                }
                current = next_prof;
            }
        }
    }

    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        guard.save_profile(&current)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn delete_node_subscription(
    state: State<'_, Arc<AppRuntime>>,
    sub_id: String,
    remove_nodes: bool,
) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let before = get_or_create_active_locked(&mut guard)?;
        let updated = engine::remove_node_subscription(&before, &sub_id, remove_nodes);
        guard.save_profile(&updated)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn test_nodes_latency(
    nodes: Vec<ProxyNode>,
) -> Result<HashMap<String, Option<u64>>, String> {
    if nodes.is_empty() {
        return Ok(HashMap::new());
    }

    let sem = Arc::new(Semaphore::new(32));
    let mut join_set = JoinSet::new();

    for node in nodes {
        let sem_clone = sem.clone();
        join_set.spawn(async move {
            let _permit = sem_clone.acquire_owned().await.ok();
            let tcp = network::test_tcp_latency(
                &node.server,
                node.port,
                3000,
                network::DEFAULT_DOH_URL,
            )
            .await;
            (node.id, tcp)
        });
    }

    let mut results = HashMap::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok((id, latency)) = res {
            results.insert(id, latency);
        }
    }

    Ok(results)
}

#[tauri::command]
async fn run_nodes_speedtest(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    mut req: speedtest::SpeedtestRequest,
) -> Result<HashMap<String, speedtest::SpeedtestNodeResult>, String> {
    let data_root = {
        let guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let root = guard.storage.data_root().to_path_buf();
        if req.context_proxies.is_empty() && req.context_groups.is_empty() {
            let settings = guard.load_settings();
            if !settings.active_profile_id.is_empty() {
                if let Some(active) = guard.load_profile(&settings.active_profile_id) {
                    req.context_proxies = active.proxies;
                    req.context_groups = active.proxy_groups;
                }
            }
        }
        root
    };

    state
        .speedtest
        .run(&data_root, req, move |ev| {
            let _ = app.emit("speedtest-progress", &ev);
        })
        .await
}

#[tauri::command]
async fn cancel_nodes_speedtest(state: State<'_, Arc<AppRuntime>>) -> Result<(), String> {
    state.speedtest.cancel();
    Ok(())
}

#[tauri::command]
async fn resolve_domain_ips(domain: String) -> Result<Vec<String>, String> {
    network::resolve_domain_ips(&domain, network::DEFAULT_DOH_URL).await
}

pub async fn convert_profile_domains_with_resolver<F, Fut>(
    before: &SplitProfile,
    node_ids: &[String],
    chosen_ip: Option<&str>,
    resolver: F,
) -> Result<Option<SplitProfile>, String>
where
    F: Fn(String) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = Result<Vec<String>, String>> + Send + 'static,
{
    let explicit_ip = chosen_ip
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.strip_prefix('[')
                .and_then(|rest| rest.strip_suffix(']'))
                .unwrap_or(s)
                .trim()
                .to_string()
        });

    if let Some(ref ip_str) = explicit_ip {
        let parsed = ip_str
            .parse::<std::net::IpAddr>()
            .map_err(|_| format!("无效的 IP 地址: {ip_str}"))?;
        if network::is_rejected_resolved_ip(&parsed) {
            return Err(format!("已拦截 Fake-IP 或保留地址: {ip_str}"));
        }
    }

    let target_keys: HashSet<&str> = node_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();

    let select_all_domains = target_keys.is_empty();
    let is_target_node = |n: &ProxyNode| -> bool {
        if select_all_domains {
            !network::is_ip_literal(&n.server)
        } else {
            node_matches_keys(n, &target_keys)
        }
    };

    if select_all_domains && !before.proxies.iter().any(|n| is_target_node(n)) {
        return Ok(None);
    }

    let resolved_map: HashMap<String, String> = if let Some(ip_str) = explicit_ip {
        before
            .proxies
            .iter()
            .filter(|n| is_target_node(n))
            .map(|n| (n.id.clone(), ip_str.clone()))
            .collect()
    } else {
        let resolvable_domain = |n: &ProxyNode| -> Option<String> {
            if !network::is_ip_literal(&n.server) {
                let s = n.server.trim();
                if s.is_empty() {
                    None
                } else {
                    Some(s.to_string())
                }
            } else if !select_all_domains {
                n.original_domain
                    .as_deref()
                    .map(str::trim)
                    .filter(|d| !d.is_empty() && !network::is_ip_literal(d))
                    .map(|d| d.to_string())
            } else {
                None
            }
        };

        let unique_domains: HashSet<String> = before
            .proxies
            .iter()
            .filter(|n| is_target_node(n))
            .filter_map(resolvable_domain)
            .collect();

        let resolver = Arc::new(resolver);
        let sem = Arc::new(Semaphore::new(12));
        let mut set = JoinSet::new();
        for dom in unique_domains {
            let sem_c = sem.clone();
            let resolver_c = resolver.clone();
            set.spawn(async move {
                let _permit = sem_c.acquire_owned().await.ok();
                let ip = resolver_c(dom.clone())
                    .await
                    .ok()
                    .and_then(|v| {
                        v.into_iter().find_map(|cand| {
                            let clean = cand
                                .trim()
                                .strip_prefix('[')
                                .and_then(|r| r.strip_suffix(']'))
                                .unwrap_or(cand.trim())
                                .trim();
                            let parsed = clean.parse::<std::net::IpAddr>().ok()?;
                            if network::is_rejected_resolved_ip(&parsed) {
                                None
                            } else {
                                Some(parsed.to_string())
                            }
                        })
                    });
                (dom, ip)
            });
        }

        let mut domain_to_ip: HashMap<String, String> = HashMap::new();
        while let Some(res) = set.join_next().await {
            if let Ok((dom, Some(ip))) = res {
                domain_to_ip.insert(dom, ip);
            }
        }

        let mut by_node_id = HashMap::new();
        for node in &before.proxies {
            if is_target_node(node) {
                if let Some(dom) = resolvable_domain(node) {
                    if let Some(ip) = domain_to_ip.get(&dom) {
                        by_node_id.insert(node.id.clone(), ip.clone());
                    }
                }
            }
        }
        by_node_id
    };

    if resolved_map.is_empty() {
        return Err("未能将选中节点域名解析为有效真实 IP".to_string());
    }

    let mut updated = before.clone();
    updated.proxies = before
        .proxies
        .iter()
        .map(|node| {
            if let Some(ip) = resolved_map.get(&node.id) {
                engine::replace_node_server_with_ip(node, ip)
            } else {
                node.clone()
            }
        })
        .collect();
    updated.meta.updated_at = storage::now_millis();

    Ok(Some(updated))
}

pub fn restore_profile_nodes_domain(
    before: &SplitProfile,
    node_ids: &[String],
) -> Result<Option<SplitProfile>, String> {
    let target_keys: HashSet<&str> = node_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();

    let restore_all = target_keys.is_empty();
    let mut restored_count = 0usize;

    let next_proxies: Vec<ProxyNode> = before
        .proxies
        .iter()
        .map(|node| {
            let should_try = if restore_all {
                network::is_ip_literal(&node.server)
            } else {
                node_matches_keys(node, &target_keys)
            };
            if should_try {
                if let Some(restored) = engine::restore_node_domain(node) {
                    restored_count += 1;
                    return restored;
                }
            }
            node.clone()
        })
        .collect();

    if restored_count == 0 {
        return if restore_all {
            Ok(None)
        } else {
            Err("未找到可恢复原域名的节点".to_string())
        };
    }

    let mut updated = before.clone();
    updated.proxies = next_proxies;
    updated.meta.updated_at = storage::now_millis();
    Ok(Some(updated))
}

#[tauri::command]
async fn convert_nodes_domain_to_ip(
    state: State<'_, Arc<AppRuntime>>,
    node_ids: Vec<String>,
    chosen_ip: Option<String>,
) -> Result<PoolSnapshot, String> {
    let before = {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        get_or_create_active_locked(&mut guard)?
    };

    let updated_opt = convert_profile_domains_with_resolver(
        &before,
        &node_ids,
        chosen_ip.as_deref(),
        |dom| async move { network::resolve_domain_ips(&dom, network::DEFAULT_DOH_URL).await },
    )
    .await?;

    if let Some(updated) = updated_opt {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        guard.save_profile(&updated)?;
    }

    state.build_snapshot()
}

#[tauri::command]
async fn restore_nodes_domain(
    state: State<'_, Arc<AppRuntime>>,
    node_ids: Vec<String>,
) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let before = get_or_create_active_locked(&mut guard)?;
        if let Some(updated) = restore_profile_nodes_domain(&before, &node_ids)? {
            guard.save_profile(&updated)?;
        }
    }
    state.build_snapshot()
}

#[tauri::command]
async fn parse_raw_node_yaml(raw_yaml: String) -> Result<Vec<ProxyNode>, String> {
    let trimmed = raw_yaml.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if uri_parser::looks_like_uri_list(trimmed) {
        let (mut list, _) = uri_parser::parse_batch_lenient(trimmed);
        for n in &mut list {
            n.source = NodeSource::Custom;
        }
        if !list.is_empty() {
            return Ok(engine::deduplicate_nodes(&list));
        }
    }
    if let Some(decoded) = uri_parser::try_decode_base64_subscription(trimmed) {
        let (mut list, _) = uri_parser::parse_batch_lenient(&decoded);
        for n in &mut list {
            n.source = NodeSource::Custom;
        }
        if !list.is_empty() {
            return Ok(engine::deduplicate_nodes(&list));
        }
    }
    engine::parse_nodes_from_yaml(trimmed, NodeSource::Custom, None)
}

#[tauri::command]
async fn toggle_sub_server(
    state: State<'_, Arc<AppRuntime>>,
    running: bool,
    port: Option<u16>,
) -> Result<PoolSnapshot, String> {
    let mut settings = state.settings_snapshot();
    if let Some(p) = port {
        if p == 0 {
            return Err("订阅端口无效".to_string());
        }
        settings.sub_port = p;
    }
    if settings.sub_port == 0 {
        settings.sub_port = 17890;
    }

    if running {
        let bound = state
            .sub_server
            .start_or_restart(settings.sub_port, state.inner().clone())
            .await?;
        settings.sub_port = bound;
        settings.sub_running = true;
    } else {
        state.sub_server.stop().await;
        settings.sub_running = false;
    }

    {
        let mut guard = state
            .store
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        guard.save_settings(&settings)?;
    }

    state.build_snapshot()
}

#[tauri::command]
async fn open_clash_import(sub_url: String) -> Result<(), String> {
    let scheme_url = build_clash_import_scheme_url(&sub_url)?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        Command::new("cmd")
            .raw_arg(format!("/C start \"\" \"{scheme_url}\""))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("调起 Clash 失败: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&scheme_url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("调起 Clash 失败: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&scheme_url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("调起 Clash 失败: {e}"))?;
        return Ok(());
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = scheme_url;
        Err("当前系统不支持自动调起 Clash".to_string())
    }
}

#[tauri::command]
async fn open_data_dir(state: State<'_, Arc<AppRuntime>>) -> Result<(), String> {
    let dir = state.data_dir_path();
    open_directory_in_os(&dir)
}

#[tauri::command]
async fn export_nodes_uris(nodes: Vec<ProxyNode>) -> Result<Vec<String>, String> {
    Ok(uri_parser::nodes_to_uri_list(&nodes))
}

#[tauri::command]
async fn patch_node_raw_yaml(
    node: ProxyNode,
    name: String,
    server: String,
    port: u16,
    udp: bool,
    dialer_proxy: Option<String>,
) -> Result<ProxyNode, String> {
    if name.trim().is_empty() {
        return Err("节点名称不能为空".to_string());
    }
    if server.trim().is_empty() {
        return Err("服务器地址不能为空".to_string());
    }
    if port == 0 {
        return Err("端口号无效".to_string());
    }
    Ok(engine::update_node_basic_fields(
        &node,
        &name,
        &server,
        port,
        udp,
        dialer_proxy,
    ))
}

// ============================================================================
// Cross-Device Sync (synctool) IPC Commands
// ============================================================================

#[tauri::command]
async fn sync_get_overview(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
) -> Result<SyncOverview, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(&data_root, Some(app), "getOverview", serde_json::json!({}), 20)
        .await
}

#[tauri::command]
async fn sync_set_relay_mode(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    mode: String,
    custom_uri: Option<String>,
) -> Result<SyncRelayStatus, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "setRelayMode",
            serde_json::json!({
                "mode": mode,
                "customUri": custom_uri.unwrap_or_default(),
            }),
            20,
        )
        .await
}

#[tauri::command]
async fn sync_unlock_official_relay(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    code: String,
) -> Result<SyncRelayStatus, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "unlockOfficialRelay",
            serde_json::json!({ "code": code }),
            20,
        )
        .await
}

#[tauri::command]
async fn sync_set_device_label(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    label: String,
) -> Result<String, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "setDeviceLabel",
            serde_json::json!({ "label": label }),
            15,
        )
        .await
}

#[tauri::command]
async fn sync_ping_relay(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    draft_uri: Option<String>,
) -> Result<SyncPingInfo, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "pingRelay",
            serde_json::json!({ "draftUri": draft_uri.unwrap_or_default() }),
            20,
        )
        .await
}

#[tauri::command]
async fn sync_list_inbox(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
) -> Result<Vec<SyncInboxItem>, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(&data_root, Some(app), "listInbox", serde_json::json!({}), 25)
        .await
}

#[tauri::command]
async fn sync_start_watch_inbox(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
) -> Result<bool, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(&data_root, Some(app), "startWatchInbox", serde_json::json!({}), 15)
        .await
}

#[tauri::command]
async fn sync_stop_watch_inbox(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
) -> Result<bool, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(&data_root, Some(app), "stopWatchInbox", serde_json::json!({}), 10)
        .await
}

#[tauri::command]
async fn sync_apply_inbox_item(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    item_id: String,
    import_mode: String,
) -> Result<SyncApplyResponse, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct BundleWrap {
        bundle_json: String,
    }
    let data_root = state.data_dir_path();
    let wrap: BundleWrap = state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "fetchInboxBundle",
            serde_json::json!({ "itemId": item_id }),
            95,
        )
        .await?;
    let summary = state.import_sync_bundle(&wrap.bundle_json, &import_mode)?;
    let snapshot = state.build_snapshot()?;
    Ok(SyncApplyResponse { summary, snapshot })
}

#[tauri::command]
async fn sync_dismiss_inbox_item(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    item_id: String,
) -> Result<bool, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "dismissInboxItem",
            serde_json::json!({ "itemId": item_id }),
            35,
        )
        .await
}

#[tauri::command]
async fn sync_revoke_device(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    device_id: String,
) -> Result<bool, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "revokeDevice",
            serde_json::json!({ "deviceId": device_id }),
            20,
        )
        .await
}

#[tauri::command]
async fn sync_send_to_device(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    device_id: String,
    delivery_mode: String,
    scope: Option<String>,
) -> Result<SyncDirectSendResult, String> {
    let (bundle_json, summary) = state.export_sync_bundle(scope.as_deref().unwrap_or("all"))?;
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "sendToDevice",
            serde_json::json!({
                "deviceId": device_id,
                "deliveryMode": delivery_mode,
                "bundleJson": bundle_json,
                "summary": summary,
            }),
            95,
        )
        .await
}

#[tauri::command]
async fn sync_start_pair(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    mode: i32,
    include_relay: bool,
) -> Result<SyncFlowSession, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "startPair",
            serde_json::json!({
                "mode": mode,
                "includeRelay": include_relay,
            }),
            25,
        )
        .await
}

#[tauri::command]
async fn sync_accept_pair(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    code_or_uri: String,
) -> Result<SyncFlowSession, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "acceptPair",
            serde_json::json!({ "codeOrUri": code_or_uri }),
            25,
        )
        .await
}

#[tauri::command]
async fn sync_start_oneshot_send(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    mode: i32,
    include_relay: bool,
    scope: Option<String>,
) -> Result<SyncFlowSession, String> {
    let (bundle_json, summary) = state.export_sync_bundle(scope.as_deref().unwrap_or("all"))?;
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "startOneShotSend",
            serde_json::json!({
                "mode": mode,
                "includeRelay": include_relay,
                "bundleJson": bundle_json,
                "summary": summary,
            }),
            25,
        )
        .await
}

#[tauri::command]
async fn sync_start_receive(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    code_or_uri: String,
) -> Result<SyncFlowSession, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "startReceive",
            serde_json::json!({ "codeOrUri": code_or_uri }),
            25,
        )
        .await
}

#[tauri::command]
async fn sync_apply_preview(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    preview_id: String,
    import_mode: String,
) -> Result<SyncApplyResponse, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct BundleWrap {
        bundle_json: String,
    }
    let data_root = state.data_dir_path();
    let wrap: BundleWrap = state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "takePreviewBundle",
            serde_json::json!({ "previewId": preview_id }),
            15,
        )
        .await?;
    let summary = state.import_sync_bundle(&wrap.bundle_json, &import_mode)?;
    let snapshot = state.build_snapshot()?;
    Ok(SyncApplyResponse { summary, snapshot })
}

#[tauri::command]
async fn sync_discard_preview(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    preview_id: String,
) -> Result<bool, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "discardPreview",
            serde_json::json!({ "previewId": preview_id }),
            10,
        )
        .await
}

#[tauri::command]
async fn sync_get_flow_status(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    session_id: String,
) -> Result<SyncFlowStatus, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "getFlowStatus",
            serde_json::json!({ "sessionId": session_id }),
            10,
        )
        .await
}

#[tauri::command]
async fn sync_submit_sas(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    session_id: String,
    sas_code: String,
) -> Result<bool, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "submitSas",
            serde_json::json!({
                "sessionId": session_id,
                "sasCode": sas_code,
            }),
            10,
        )
        .await
}

#[tauri::command]
async fn sync_confirm_sas(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    session_id: String,
    approved: bool,
) -> Result<bool, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "confirmSas",
            serde_json::json!({
                "sessionId": session_id,
                "approved": approved,
            }),
            10,
        )
        .await
}

#[tauri::command]
async fn sync_cancel_flow(
    app: AppHandle,
    state: State<'_, Arc<AppRuntime>>,
    session_id: String,
) -> Result<bool, String> {
    let data_root = state.data_dir_path();
    state
        .sync
        .call_rpc(
            &data_root,
            Some(app),
            "cancelFlow",
            serde_json::json!({ "sessionId": session_id }),
            10,
        )
        .await
}

// ============================================================================
// Application Bootstrap
// ============================================================================

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn show_and_focus_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let runtime = Arc::new(AppRuntime::new());
    let runtime_setup = runtime.clone();
    let runtime_close = runtime.clone();

    let mut builder = tauri::Builder::default();
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_and_focus_main(app);
        }));
    }

    builder
        .manage(runtime)
        .setup(move |_app| {
            let rt_bg = runtime_setup;
            tauri::async_runtime::spawn(async move {
                let data_root = rt_bg.data_dir_path();
                let _ = tokio::task::spawn_blocking(move || {
                    speedtest::cleanup_stale_helpers(&data_root);
                })
                .await;

                let settings = rt_bg.settings_snapshot();
                if settings.sub_running {
                    if let Ok(bound_port) = rt_bg
                        .sub_server
                        .start_or_restart(settings.sub_port, rt_bg.clone())
                        .await
                    {
                        if bound_port != settings.sub_port {
                            let _ = rt_bg.update_bound_sub_port(bound_port);
                        }
                    }
                }
            });

            Ok(())
        })
        .on_window_event(move |window, event| {
            if window.label() == "main" {
                match event {
                    WindowEvent::CloseRequested { .. } => {
                        runtime_close.speedtest.cancel();
                        runtime_close.sync.shutdown_blocking();
                    }
                    WindowEvent::Destroyed => {
                        runtime_close.speedtest.cancel();
                        runtime_close.sync.shutdown_blocking();
                        window.app_handle().exit(0);
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            select_profile,
            create_blank_profile,
            import_yaml,
            import_url,
            rename_profile,
            delete_profile,
            refresh_profile_subscription,
            compose_profile,
            mixin_from_donor,
            sync_profile_from_pool,
            save_active_profile,
            add_nodes_from_pool,
            transfer_nodes,
            upsert_node_subscription,
            refresh_node_subscription,
            refresh_all_node_subscriptions,
            delete_node_subscription,
            test_nodes_latency,
            run_nodes_speedtest,
            cancel_nodes_speedtest,
            resolve_domain_ips,
            convert_nodes_domain_to_ip,
            restore_nodes_domain,
            parse_raw_node_yaml,
            export_nodes_uris,
            patch_node_raw_yaml,
            toggle_sub_server,
            open_clash_import,
            open_data_dir,
            sync_get_overview,
            sync_set_relay_mode,
            sync_unlock_official_relay,
            sync_set_device_label,
            sync_ping_relay,
            sync_list_inbox,
            sync_start_watch_inbox,
            sync_stop_watch_inbox,
            sync_apply_inbox_item,
            sync_dismiss_inbox_item,
            sync_revoke_device,
            sync_send_to_device,
            sync_start_pair,
            sync_accept_pair,
            sync_start_oneshot_send,
            sync_start_receive,
            sync_apply_preview,
            sync_discard_preview,
            sync_get_flow_status,
            sync_submit_sas,
            sync_confirm_sas,
            sync_cancel_flow,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ConfigBox Desktop");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_clash_import_scheme_encoding() {
        let url = build_clash_import_scheme_url("http://127.0.0.1:17890/sub/active.yaml").unwrap();
        assert_eq!(
            url,
            "clash://install-config?url=http%3A%2F%2F127.0.0.1%3A17890%2Fsub%2Factive.yaml"
        );
        assert!(build_clash_import_scheme_url("").is_err());
        assert!(build_clash_import_scheme_url("file:///etc/passwd").is_err());
    }

    #[tokio::test]
    async fn test_batch_domain_conversion_survives_reload_and_unresolvable_first_task() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "configbox_conv_{}",
            Uuid::new_v4().simple()
        ));
        let mgr = StorageManager::with_root(tmp_dir.clone(), true);

        let raw_yaml = r#"proxies:
  - name: "Dead-First"
    type: trojan
    server: dead.invalid
    port: 443
    password: p1
  - name: "FakeIP-Blocked"
    type: trojan
    server: fakeip.example.com
    port: 443
    password: p2
  - name: "VLESS-WS-Slow"
    type: vless
    server: ws.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    tls: true
    network: ws
    ws-opts:
      path: /ws
  - name: "Trojan-IPv6-Slow"
    type: trojan
    server: v6.example.com
    port: 443
    password: p4
"#;
        let initial = engine::split_config(raw_yaml, "批量转IP测试", "").unwrap();
        let saved = mgr.save_profile(&initial).unwrap();

        // Simulate snapshot sent to frontend, then independent reload inside IPC command
        let frontend_snap = mgr.load_profile(&saved.meta.id).unwrap();
        let frontend_ids: Vec<String> = frontend_snap.proxies.iter().map(|n| n.id.clone()).collect();
        let reloaded_active = mgr.load_profile(&saved.meta.id).unwrap();
        assert_eq!(
            frontend_ids,
            reloaded_active.proxies.iter().map(|n| n.id.clone()).collect::<Vec<_>>()
        );

        let converted = convert_profile_domains_with_resolver(
            &reloaded_active,
            &frontend_ids,
            None,
            |dom| async move {
                match dom.as_str() {
                    // Finishes immediately with Err so JoinSet yields None FIRST!
                    "dead.invalid" => Err("NXDOMAIN".to_string()),
                    // Finishes quickly with Fake-IP which must be rejected!
                    "fakeip.example.com" => Ok(vec!["198.18.0.99".to_string()]),
                    // Finishes slower — previously dropped by early-exit `while let` bug!
                    "ws.example.com" => {
                        tokio::time::sleep(std::time::Duration::from_millis(35)).await;
                        Ok(vec!["203.0.113.10".to_string()])
                    }
                    "v6.example.com" => {
                        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                        Ok(vec!["[2001:db8::42]".to_string()])
                    }
                    _ => Err("unexpected domain".to_string()),
                }
            },
        )
        .await
        .expect("batch conversion succeeds despite unresolvable & Fake-IP entries")
        .expect("updated profile returned");

        assert_eq!("dead.invalid", converted.proxies[0].server);
        assert_eq!("fakeip.example.com", converted.proxies[1].server);
        assert_eq!("203.0.113.10", converted.proxies[2].server);
        assert_eq!("2001:db8::42", converted.proxies[3].server);

        let ws_map = yaml_codec::parse_map(&converted.proxies[2].raw_yaml).unwrap();
        assert_eq!(
            Some("ws.example.com".to_string()),
            yaml_codec::val_to_string(ws_map.get("servername"))
        );
        let ws_opts = yaml_codec::value_to_map(ws_map.get("ws-opts").unwrap()).unwrap();
        let ws_headers = yaml_codec::value_to_map(ws_opts.get("headers").unwrap()).unwrap();
        assert_eq!(
            Some("ws.example.com".to_string()),
            yaml_codec::val_to_string(ws_headers.get("Host"))
        );

        let v6_map = yaml_codec::parse_map(&converted.proxies[3].raw_yaml).unwrap();
        assert_eq!(
            Some("v6.example.com".to_string()),
            yaml_codec::val_to_string(v6_map.get("sni"))
        );

        // Verify explicit chosen_ip works by node name fallback AND blocks Fake-IP
        let by_name = convert_profile_domains_with_resolver(
            &reloaded_active,
            &["Dead-First".to_string()],
            Some("[2001:db8::99]"),
            |_| async { Err::<Vec<String>, String>("unused".to_string()) },
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!("2001:db8::99", by_name.proxies[0].server);

        let fake_err = convert_profile_domains_with_resolver(
            &reloaded_active,
            &frontend_ids[..1],
            Some("198.18.0.5"),
            |_| async { Err::<Vec<String>, String>("unused".to_string()) },
        )
        .await;
        assert!(fake_err.is_err());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_domain_to_ip_switch_rename_persist_and_restore_roundtrip() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "configbox_restore_{}",
            Uuid::new_v4().simple()
        ));
        let mgr = StorageManager::with_root(tmp_dir.clone(), true);

        let raw_yaml = r#"proxies:
  - name: "香港节点 01"
    type: vless
    server: hk01.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    tls: true
    udp: true
  - name: "原生IP节点"
    type: socks5
    server: 198.51.100.25
    port: 1080
    udp: true
"#;
        let initial = engine::split_config(raw_yaml, "恢复域名闭环测试", "").unwrap();
        let saved0 = mgr.save_profile(&initial).unwrap();
        let hk_id = saved0.proxies[0].id.clone();
        let native_ip_id = saved0.proxies[1].id.clone();

        // Step 1: Convert hk01.example.com -> 1.1.1.1
        let step1 = convert_profile_domains_with_resolver(
            &saved0,
            std::slice::from_ref(&hk_id),
            Some("1.1.1.1"),
            |_| async { Err::<Vec<String>, String>("unused".to_string()) },
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!("1.1.1.1", step1.proxies[0].server);
        assert_eq!(
            Some("hk01.example.com".to_string()),
            step1.proxies[0].original_domain
        );

        // Step 2: Switch IP 1.1.1.1 -> 1.0.0.1 (explicit chosen_ip AND re-resolve via original_domain)
        let step2_explicit = convert_profile_domains_with_resolver(
            &step1,
            std::slice::from_ref(&hk_id),
            Some("1.0.0.1"),
            |_| async { Err::<Vec<String>, String>("unused".to_string()) },
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!("1.0.0.1", step2_explicit.proxies[0].server);
        assert_eq!(
            Some("hk01.example.com".to_string()),
            step2_explicit.proxies[0].original_domain
        );

        let step2_reresolved = convert_profile_domains_with_resolver(
            &step2_explicit,
            std::slice::from_ref(&hk_id),
            None,
            |dom| async move {
                assert_eq!("hk01.example.com", dom);
                Ok(vec!["1.0.0.1".to_string()])
            },
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!("1.0.0.1", step2_reresolved.proxies[0].server);
        assert_eq!(
            Some("hk01.example.com".to_string()),
            step2_reresolved.proxies[0].original_domain
        );

        // Step 3: Rename node -> save_profile -> load_profile
        let mut renamed_prof = step2_reresolved.clone();
        renamed_prof.proxies[0] = engine::update_node_basic_fields(
            &renamed_prof.proxies[0],
            "香港节点 01 · 已转IP",
            &renamed_prof.proxies[0].server,
            renamed_prof.proxies[0].port,
            renamed_prof.proxies[0].udp,
            None,
        );
        let saved_renamed = mgr.save_profile(&renamed_prof).unwrap();
        let loaded = mgr.load_profile(&saved_renamed.meta.id).unwrap();
        assert_eq!("1.0.0.1", loaded.proxies[0].server);
        assert_eq!(
            Some("hk01.example.com".to_string()),
            loaded.proxies[0].original_domain
        );

        // Native IP node without original_domain cannot be restored individually
        assert!(restore_profile_nodes_domain(&loaded, &[native_ip_id]).is_err());

        // Step 4: Restore domain -> restores hk01.example.com in server & raw_yaml and clears original_domain
        let restored = restore_profile_nodes_domain(&loaded, &[])
            .expect("batch restore succeeds")
            .expect("some profile returned");
        assert_eq!("hk01.example.com", restored.proxies[0].server);
        assert_eq!(None, restored.proxies[0].original_domain);
        let restored_map = yaml_codec::parse_map(&restored.proxies[0].raw_yaml).unwrap();
        assert_eq!(
            Some("hk01.example.com".to_string()),
            yaml_codec::val_to_string(restored_map.get("server"))
        );
        // Native IP node remains untouched
        assert_eq!("198.51.100.25", restored.proxies[1].server);

        // Restoring again with empty node_ids returns Ok(None)
        assert!(restore_profile_nodes_domain(&restored, &[])
            .unwrap()
            .is_none());

        // Verify compile_config never leaks originalDomain / original_domain
        let compiled = engine::compile_config(&loaded);
        assert!(!compiled.contains("originalDomain"));
        assert!(!compiled.contains("original_domain"));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_app_runtime_cache_single_item_update_and_flow_map_patch() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "configbox_rt_cache_{}",
            Uuid::new_v4().simple()
        ));
        let mgr = StorageManager::with_root(tmp_dir.clone(), true);
        let rt = AppRuntime::with_storage(mgr);

        let snap0 = rt.build_snapshot().unwrap();
        let active_id = snap0.active_profile.as_ref().unwrap().meta.id.clone();

        let flow_nodes = engine::parse_nodes_from_yaml(
            "- {name: FlowNode, type: vless, server: flow.example.com, port: 443, uuid: 11111111-2222-3333-4444-555555555555, tls: true, network: ws, ws-opts: {path: /ws, headers: {Host: flow.example.com}}}",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        let patched = patch_node_raw_yaml(
            flow_nodes[0].clone(),
            "FlowNode-Edited".to_string(),
            "198.51.100.88".to_string(),
            8443,
            false,
            Some("DIRECT".to_string()),
        )
        .await
        .unwrap();
        assert_eq!(patched.name, "FlowNode-Edited");
        assert_eq!(patched.server, "198.51.100.88");
        assert_eq!(patched.port, 8443);
        assert!(!patched.udp);
        let patched_map = yaml_codec::parse_map(&patched.raw_yaml).unwrap();
        assert!(patched_map.contains_key("ws-opts"));

        let snap1 = rt.update_single_node(&active_id, patched.clone()).unwrap();
        assert_eq!(snap1.active_profile.as_ref().unwrap().proxies.len(), 1);
        let runtime_yaml = std::fs::read_to_string(tmp_dir.join("runtime").join("active.yaml")).unwrap();
        assert!(runtime_yaml.contains("FlowNode-Edited"));
        assert!(runtime_yaml.contains("198.51.100.88"));

        let uris = export_nodes_uris(vec![patched]).await.unwrap();
        assert_eq!(uris.len(), 1);
        assert!(uris[0].starts_with("vless://"));
        assert!(uris[0].contains("FlowNode-Edited"));

        let mut g = snap1.active_profile.as_ref().unwrap().proxy_groups[0].clone();
        g.enabled = false;
        let snap2 = rt.update_single_group(&active_id, g).unwrap();
        assert!(!snap2.active_profile.as_ref().unwrap().proxy_groups[0].enabled);

        rt.reload_from_disk().unwrap();
        let snap3 = rt.build_snapshot().unwrap();
        assert_eq!(snap3.active_profile.as_ref().unwrap().proxies[0].name, "FlowNode-Edited");

        // Verify export_sync_bundle + import_sync_bundle (merge & overwrite)
        let (bundle_json, summary) = rt.export_sync_bundle("all").unwrap();
        assert_eq!(summary.profile_count, 1);

        let tmp_dir2 = std::env::temp_dir().join(format!(
            "configbox_rt_sync_{}",
            Uuid::new_v4().simple()
        ));
        let rt2 = AppRuntime::with_storage(StorageManager::with_root(tmp_dir2.clone(), true));
        let merge_sum = rt2.import_sync_bundle(&bundle_json, "merge").unwrap();
        assert_eq!(merge_sum.profiles_added, 1);
        assert_eq!(merge_sum.total_profiles, 2);

        let overwrite_sum = rt2.import_sync_bundle(&bundle_json, "overwrite").unwrap();
        assert_eq!(overwrite_sum.profiles_updated, 1);
        assert_eq!(overwrite_sum.total_profiles, 1);

        let _ = std::fs::remove_dir_all(&tmp_dir);
        let _ = std::fs::remove_dir_all(&tmp_dir2);
    }
}
