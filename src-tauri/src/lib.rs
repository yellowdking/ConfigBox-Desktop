pub mod engine;
pub mod mihomo;
pub mod models;
pub mod network;
pub mod storage;
pub mod sub_server;
pub mod uri_parser;
pub mod yaml_codec;

use crate::models::{
    DesktopSettings, DonorSelection, GlobalPoolNode, NodeSource, NodeSubscription, PoolSnapshot,
    ProxyGroupEntry, ProxyNode, SplitProfile,
};
use crate::storage::StorageManager;
use crate::sub_server::{
    ResolvedSubscription, SubAuthPolicy, SubServerController, SubscriptionProvider,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, State, WindowEvent,
};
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartPasteResponse {
    pub snapshot: PoolSnapshot,
    pub message: String,
}

pub struct AppRuntime {
    storage: Mutex<StorageManager>,
    sub_server: SubServerController,
}

impl AppRuntime {
    pub fn new() -> Self {
        let storage = StorageManager::new();
        let mut settings = storage.load_settings();
        // Seed a clean starter profile on very first launch if profiles/ is empty
        let existing = storage.list_profiles();
        if existing.is_empty() {
            let starter = engine::create_blank_profile("默认配置", true);
            if let Ok(saved) = storage.save_profile(&starter) {
                settings.active_profile_id = saved.meta.id.clone();
                let _ = storage.save_settings(&settings);
            }
        }
        let active_opt = if !settings.active_profile_id.is_empty() {
            storage.load_profile(&settings.active_profile_id)
        } else {
            storage.load_all_profiles().into_iter().next()
        };
        if let Some(active) = active_opt {
            let compiled = engine::compile_config(&active);
            let _ = crate::storage::write_text_atomic(&storage.runtime_yaml_path(), &compiled);
        }
        Self {
            storage: Mutex::new(storage),
            sub_server: SubServerController::new(),
        }
    }

    pub fn is_portable(&self) -> bool {
        self.storage
            .lock()
            .map(|s| s.is_portable())
            .unwrap_or(false)
    }

    pub fn data_dir_path(&self) -> std::path::PathBuf {
        self.storage
            .lock()
            .map(|s| s.data_root().to_path_buf())
            .unwrap_or_else(|_| std::path::PathBuf::from("./BoxConfig"))
    }

    pub fn data_dir_string(&self) -> String {
        self.storage
            .lock()
            .map(|s| s.data_dir_string())
            .unwrap_or_else(|_| "./BoxConfig".to_string())
    }

    pub fn settings_snapshot(&self) -> DesktopSettings {
        self.storage
            .lock()
            .map(|s| s.load_settings())
            .unwrap_or_default()
    }

    pub fn runtime_yaml_path(&self) -> std::path::PathBuf {
        self.storage
            .lock()
            .map(|s| s.runtime_yaml_path())
            .unwrap_or_else(|_| std::path::PathBuf::from("./BoxConfig/runtime/active.yaml"))
    }

    pub fn build_snapshot(&self) -> Result<PoolSnapshot, String> {
        let mut guard = self
            .storage
            .lock()
            .map_err(|_| "存储状态锁异常".to_string())?;

        let data_dir = guard.data_dir_string();
        let runtime_yaml_path = guard.runtime_yaml_path();
        let mut settings = guard.load_settings();
        let all_profiles = guard.load_all_profiles();
        let profiles = all_profiles.iter().map(|p| p.meta.clone()).collect::<Vec<_>>();
        let global_node_pool = engine::build_global_node_pool(&all_profiles);

        let mut active_profile = if !settings.active_profile_id.is_empty() {
            all_profiles
                .iter()
                .find(|p| p.meta.id == settings.active_profile_id)
                .cloned()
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

        let (previous_yaml, can_undo, can_redo) = if let Some(ref active) = active_profile {
            guard.ensure_history(&active.meta.id, &compiled_yaml);
            guard.history_flags(&active.meta.id, &compiled_yaml)
        } else {
            (String::new(), false, false)
        };

        drop(guard);

        if !compiled_yaml.is_empty()
            && std::fs::read_to_string(&runtime_yaml_path).ok().as_deref()
                != Some(compiled_yaml.as_str())
        {
            let _ = crate::storage::write_text_atomic(&runtime_yaml_path, &compiled_yaml);
        }

        let lan_ips = network::list_lan_ips();
        let sub_server_running = self.sub_server.is_running();

        Ok(PoolSnapshot {
            profiles,
            all_profiles,
            global_node_pool,
            active_profile,
            compiled_yaml,
            previous_yaml,
            settings,
            sub_server_running,
            lan_ips,
            can_undo,
            can_redo,
            data_dir,
        })
    }

    pub async fn maybe_auto_reload_mihomo(&self) {
        let (auto_reload, api_url, secret, yaml_opt, runtime_path) = {
            let Ok(guard) = self.storage.lock() else {
                return;
            };
            let settings = guard.load_settings();
            if !settings.auto_reload_mihomo || settings.mihomo_api_url.trim().is_empty() {
                return;
            }
            let active = if !settings.active_profile_id.is_empty() {
                guard.load_profile(&settings.active_profile_id)
            } else {
                guard.load_all_profiles().into_iter().next()
            };
            let yaml = active.as_ref().map(engine::compile_config);
            (
                settings.auto_reload_mihomo,
                settings.mihomo_api_url,
                settings.mihomo_secret,
                yaml,
                guard.runtime_yaml_path(),
            )
        };

        if auto_reload {
            if let Some(yaml) = yaml_opt {
                let _ = mihomo::reload_mihomo(&api_url, &secret, &yaml, &runtime_path).await;
            }
        }
    }
}

impl SubscriptionProvider for AppRuntime {
    fn auth_policy(&self) -> SubAuthPolicy {
        let settings = self.settings_snapshot();
        SubAuthPolicy {
            lan_share: settings.lan_share,
            lan_token: settings.lan_token,
        }
    }

    fn resolve_active(&self) -> Option<ResolvedSubscription> {
        let guard = self.storage.lock().ok()?;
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

        let guard = self.storage.lock().ok()?;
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

fn generate_lan_token() -> String {
    Uuid::new_v4().simple().to_string()[..12].to_string()
}

fn get_or_create_active_locked(guard: &mut StorageManager) -> Result<SplitProfile, String> {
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

fn remove_member_from_groups(groups: &[ProxyGroupEntry], removed_name: &str) -> Vec<ProxyGroupEntry> {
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

fn copy_text_to_os_clipboard(text: &str) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        if let Ok(mut child) = Command::new("clip")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            let _ = child.wait();
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(mut child) = Command::new("pbcopy")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            let _ = child.wait();
        }
    }

    #[cfg(target_os = "linux")]
    {
        let spawned = Command::new("wl-copy")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .or_else(|_| {
                Command::new("xclip")
                    .args(["-selection", "clipboard"])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
            });
        if let Ok(mut child) = spawned {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            let _ = child.wait();
        }
    }
}

fn is_single_http_subscription_url(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.contains('\n') || trimmed.contains('\r') || trimmed.contains(' ') {
        return false;
    }
    if trimmed.starts_with("https://") {
        return true;
    }
    if trimmed.starts_with("http://") {
        if let Ok(parsed) = url::Url::parse(trimmed) {
            // Distinguish HTTP subscription URL from `http://user:pass@host:port#node`
            if !parsed.username().is_empty() || parsed.password().is_some() {
                return false;
            }
            return parsed.path().len() > 1 || parsed.query().is_some();
        }
    }
    false
}

fn looks_like_full_clash_config(text: &str) -> bool {
    let has_groups = text.contains("\nproxy-groups:") || text.starts_with("proxy-groups:");
    let has_rules = text.contains("\nrules:") || text.starts_with("rules:");
    let has_providers = text.contains("\nrule-providers:") || text.starts_with("rule-providers:");
    has_groups || has_rules || has_providers
}

// ============================================================================
// Tauri v2 IPC Commands (34 exact handlers)
// ============================================================================

#[tauri::command]
async fn get_snapshot(state: State<'_, Arc<AppRuntime>>) -> Result<PoolSnapshot, String> {
    let settings = state.settings_snapshot();
    let _ = state
        .sub_server
        .restart_or_ensure(settings.sub_port, settings.lan_share, state.inner().clone())
        .await;
    state.build_snapshot()
}

#[tauri::command]
async fn select_profile(
    state: State<'_, Arc<AppRuntime>>,
    profile_id: String,
) -> Result<PoolSnapshot, String> {
    {
        let guard = state
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        if guard.load_profile(&profile_id).is_none() {
            return Err("目标配置不存在".to_string());
        }
        let mut settings = guard.load_settings();
        settings.active_profile_id = profile_id;
        guard.save_settings(&settings)?;
    }
    state.maybe_auto_reload_mihomo().await;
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
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let blank = engine::create_blank_profile(clean_name, with_starter.unwrap_or(true));
        let saved = guard.save_profile(&blank)?;
        let compiled = engine::compile_config(&saved);
        guard.ensure_history(&saved.meta.id, &compiled);

        let mut settings = guard.load_settings();
        settings.active_profile_id = saved.meta.id;
        guard.save_settings(&settings)?;
    }
    state.maybe_auto_reload_mihomo().await;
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
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let saved = guard.save_profile(&split)?;
        let compiled = engine::compile_config(&saved);
        guard.ensure_history(&saved.meta.id, &compiled);

        let mut settings = guard.load_settings();
        settings.active_profile_id = saved.meta.id;
        guard.save_settings(&settings)?;
    }
    state.maybe_auto_reload_mihomo().await;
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
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let saved = guard.save_profile(&split)?;
        let compiled = engine::compile_config(&saved);
        guard.ensure_history(&saved.meta.id, &compiled);

        let mut settings = guard.load_settings();
        settings.active_profile_id = saved.meta.id;
        guard.save_settings(&settings)?;
    }
    state.maybe_auto_reload_mihomo().await;
    state.build_snapshot()
}

#[tauri::command]
async fn smart_paste(
    state: State<'_, Arc<AppRuntime>>,
    text: String,
) -> Result<SmartPasteResponse, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("粘贴内容为空".to_string());
    }

    // 1. Remote HTTP(S) subscription URL
    if is_single_http_subscription_url(trimmed) {
        let snap = import_url(state, trimmed.to_string(), None).await?;
        let cnt = snap
            .active_profile
            .as_ref()
            .map(|p| p.proxies.len())
            .unwrap_or(0);
        return Ok(SmartPasteResponse {
            snapshot: snap,
            message: format!("已拉取订阅（{cnt} 节点）"),
        });
    }

    // 2. Full Clash configuration YAML -> new profile in Config Pool
    if looks_like_full_clash_config(trimmed) {
        if let Ok(split) = engine::split_config(trimmed, "粘贴配置", "") {
            let node_cnt = split.proxies.len();
            let group_cnt = split.proxy_groups.len();
            {
                let mut guard = state
                    .storage
                    .lock()
                    .map_err(|_| "存储锁异常".to_string())?;
                let saved = guard.save_profile(&split)?;
                let compiled = engine::compile_config(&saved);
                guard.ensure_history(&saved.meta.id, &compiled);
                let mut settings = guard.load_settings();
                settings.active_profile_id = saved.meta.id;
                guard.save_settings(&settings)?;
            }
            state.maybe_auto_reload_mihomo().await;
            let snapshot = state.build_snapshot()?;
            return Ok(SmartPasteResponse {
                snapshot,
                message: format!("已导入配置（{node_cnt} 节点 · {group_cnt} 策略组）"),
            });
        }
    }

    // 3. Proxy URI list or Base64 subscription block -> add Custom nodes to active profile
    let mut parsed_nodes: Vec<ProxyNode> = Vec::new();
    if uri_parser::looks_like_uri_list(trimmed) {
        let (mut list, _) = uri_parser::parse_batch_lenient(trimmed);
        for n in &mut list {
            n.source = NodeSource::Custom;
        }
        parsed_nodes = list;
    } else if let Some(decoded) = uri_parser::try_decode_base64_subscription(trimmed) {
        let (mut list, _) = uri_parser::parse_batch_lenient(&decoded);
        for n in &mut list {
            n.source = NodeSource::Custom;
        }
        parsed_nodes = list;
    }

    // 4. Lenient YAML node list / single node snippet
    if parsed_nodes.is_empty() {
        if let Ok(yaml_nodes) = engine::parse_nodes_from_yaml(trimmed, NodeSource::Custom, None) {
            parsed_nodes = yaml_nodes;
        }
    }

    if !parsed_nodes.is_empty() {
        let added_count = parsed_nodes.len();
        {
            let mut guard = state
                .storage
                .lock()
                .map_err(|_| "存储锁异常".to_string())?;
            let before = get_or_create_active_locked(&mut guard)?;
            let mut existing_names: HashSet<String> =
                before.proxies.iter().map(|n| n.name.clone()).collect();

            let mut deduped = Vec::with_capacity(parsed_nodes.len());
            for mut candidate in parsed_nodes {
                candidate.source = NodeSource::Custom;
                let unique = engine::ensure_unique_node_name(&candidate, &existing_names);
                existing_names.insert(unique.name.clone());
                deduped.push(unique);
            }

            let mut updated = before.clone();
            deduped.extend(updated.proxies);
            updated.proxies = deduped;

            let saved = guard.save_profile(&updated)?;
            let after_compiled = engine::compile_config(&saved);
            guard.record_mutation(&before, &after_compiled);
        }
        state.maybe_auto_reload_mihomo().await;
        let snapshot = state.build_snapshot()?;
        return Ok(SmartPasteResponse {
            snapshot,
            message: format!("已添加 {added_count} 个节点"),
        });
    }

    Err("未识别到有效的节点链接或 YAML 配置".to_string())
}

#[tauri::command]
async fn rename_profile(
    state: State<'_, Arc<AppRuntime>>,
    profile_id: String,
    new_name: String,
    alias: Option<String>,
) -> Result<PoolSnapshot, String> {
    {
        let guard = state
            .storage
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
async fn duplicate_profile(
    state: State<'_, Arc<AppRuntime>>,
    profile_id: String,
) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let mut copy = guard
            .load_profile(&profile_id)
            .ok_or_else(|| "未找到要复制的配置".to_string())?;

        let now = storage::now_millis();
        copy.meta.id = short_id();
        copy.meta.name = format!("{} 副本", copy.meta.name);
        copy.meta.alias.clear();
        copy.meta.created_at = now;
        copy.meta.updated_at = now;
        for node in &mut copy.proxies {
            node.id = short_id();
        }
        for group in &mut copy.proxy_groups {
            group.id = short_id();
        }
        for rule in &mut copy.rules {
            rule.id = short_id();
        }

        let saved = guard.save_profile(&copy)?;
        let compiled = engine::compile_config(&saved);
        guard.ensure_history(&saved.meta.id, &compiled);

        let mut settings = guard.load_settings();
        settings.active_profile_id = saved.meta.id;
        guard.save_settings(&settings)?;
    }
    state.maybe_auto_reload_mihomo().await;
    state.build_snapshot()
}

#[tauri::command]
async fn delete_profile(
    state: State<'_, Arc<AppRuntime>>,
    profile_id: String,
) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .storage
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
    state.maybe_auto_reload_mihomo().await;
    state.build_snapshot()
}

#[tauri::command]
async fn refresh_profile_subscription(
    state: State<'_, Arc<AppRuntime>>,
    profile_id: String,
) -> Result<PoolSnapshot, String> {
    let target = {
        let guard = state
            .storage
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
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let saved = guard.save_profile(&refreshed)?;
        let after_compiled = engine::compile_config(&saved);
        guard.record_mutation(&target, &after_compiled);
    }
    state.maybe_auto_reload_mihomo().await;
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
            .storage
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
        let pool_by_key: HashMap<&str, &GlobalPoolNode> =
            pool.iter().map(|e| (e.key.as_str(), e)).collect();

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
        let compiled = engine::compile_config(&saved);
        guard.ensure_history(&saved.meta.id, &compiled);

        let mut settings = guard.load_settings();
        settings.active_profile_id = saved.meta.id;
        guard.save_settings(&settings)?;
    }

    state.maybe_auto_reload_mihomo().await;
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
            .storage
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
        let saved = guard.save_profile(&updated)?;
        let after_compiled = engine::compile_config(&saved);
        guard.record_mutation(&active, &after_compiled);
    }
    state.maybe_auto_reload_mihomo().await;
    state.build_snapshot()
}

#[tauri::command]
async fn sync_profile_from_pool(
    state: State<'_, Arc<AppRuntime>>,
    profile_id: Option<String>,
) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .storage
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
        let saved = guard.save_profile(&synced)?;
        let after_compiled = engine::compile_config(&saved);
        guard.record_mutation(&target, &after_compiled);
    }
    state.maybe_auto_reload_mihomo().await;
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
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let before = guard.load_profile(&profile.meta.id);
        let saved = guard.save_profile(&profile)?;
        let after_compiled = engine::compile_config(&saved);

        if let Some(prev) = before {
            guard.record_mutation(&prev, &after_compiled);
        } else {
            guard.ensure_history(&saved.meta.id, &after_compiled);
        }

        let mut settings = guard.load_settings();
        if settings.active_profile_id != saved.meta.id {
            settings.active_profile_id = saved.meta.id;
            guard.save_settings(&settings)?;
        }
    }
    state.maybe_auto_reload_mihomo().await;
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
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let all = guard.load_all_profiles();
        let pool = engine::build_global_node_pool(&all);
        let pool_by_key: HashMap<&str, &GlobalPoolNode> =
            pool.iter().map(|e| (e.key.as_str(), e)).collect();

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

        let mut current = before.clone();
        for entry in picked.into_iter().rev() {
            let mut node_with_origin = entry.node;
            node_with_origin.origin_profile_id = Some(entry.origin_profile_id);
            node_with_origin.origin_profile_name = Some(entry.origin_profile_name);
            let (next_prof, _) =
                engine::copy_node_to_profile(&current, &node_with_origin, &target_groups);
            current = next_prof;
        }

        let saved = guard.save_profile(&current)?;
        let after_compiled = engine::compile_config(&saved);
        guard.record_mutation(&before, &after_compiled);
    }
    state.maybe_auto_reload_mihomo().await;
    state.build_snapshot()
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
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let active_before = get_or_create_active_locked(&mut guard)?;
        if active_before.meta.id == target_profile_id {
            return Err("目标配置不能与当前配置相同".to_string());
        }
        let target_before = guard
            .load_profile(&target_profile_id)
            .ok_or_else(|| "目标配置不存在".to_string())?;

        let id_set: HashSet<&str> = node_ids.iter().map(String::as_str).collect();
        let selected: Vec<ProxyNode> = active_before
            .proxies
            .iter()
            .filter(|n| id_set.contains(n.id.as_str()))
            .cloned()
            .collect();

        if selected.is_empty() {
            return Err("未选中有效节点".to_string());
        }

        let mut updated_target = target_before.clone();
        for mut node in selected.iter().rev().cloned() {
            if node.origin_profile_id.is_none() {
                node.origin_profile_id = Some(active_before.meta.id.clone());
                node.origin_profile_name = Some(active_before.meta.name.clone());
            }
            let (next_t, _) =
                engine::copy_node_to_profile(&updated_target, &node, &target_groups);
            updated_target = next_t;
        }
        let saved_target = guard.save_profile(&updated_target)?;
        let target_compiled = engine::compile_config(&saved_target);
        guard.record_mutation(&target_before, &target_compiled);

        if move_nodes {
            let removed_names: HashSet<String> =
                selected.iter().map(|n| n.name.clone()).collect();
            let remaining_proxies: Vec<ProxyNode> = active_before
                .proxies
                .iter()
                .filter(|n| !id_set.contains(n.id.as_str()))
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

            let mut next_active = active_before.clone();
            next_active.proxies = remaining_proxies;
            next_active.proxy_groups = cleaned_groups;
            next_active.node_subscriptions = updated_subs;

            let saved_active = guard.save_profile(&next_active)?;
            let active_compiled = engine::compile_config(&saved_active);
            guard.record_mutation(&active_before, &active_compiled);
        }
    }
    state.maybe_auto_reload_mihomo().await;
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
            .storage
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
            let mut copy = before.clone();
            if let Some(existing) = copy.node_subscriptions.iter_mut().find(|s| s.id == sub.id) {
                *existing = sub;
            } else {
                copy.node_subscriptions.push(sub);
            }
            copy
        };

        let saved = guard.save_profile(&updated)?;
        let after_compiled = engine::compile_config(&saved);
        guard.record_mutation(&before, &after_compiled);
    }

    state.maybe_auto_reload_mihomo().await;
    state.build_snapshot()
}

#[tauri::command]
async fn refresh_node_subscription(
    state: State<'_, Arc<AppRuntime>>,
    sub_id: String,
) -> Result<PoolSnapshot, String> {
    let (before, mut sub) = {
        let mut guard = state
            .storage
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
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let saved = guard.save_profile(&updated)?;
        let after_compiled = engine::compile_config(&saved);
        guard.record_mutation(&before, &after_compiled);
    }
    state.maybe_auto_reload_mihomo().await;
    state.build_snapshot()
}

#[tauri::command]
async fn refresh_all_node_subscriptions(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<PoolSnapshot, String> {
    let before = {
        let mut guard = state
            .storage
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
    for mut sub in before.node_subscriptions.clone() {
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
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let saved = guard.save_profile(&current)?;
        let after_compiled = engine::compile_config(&saved);
        guard.record_mutation(&before, &after_compiled);
    }
    state.maybe_auto_reload_mihomo().await;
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
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let before = get_or_create_active_locked(&mut guard)?;
        let updated = engine::remove_node_subscription(&before, &sub_id, remove_nodes);
        let saved = guard.save_profile(&updated)?;
        let after_compiled = engine::compile_config(&saved);
        guard.record_mutation(&before, &after_compiled);
    }
    state.maybe_auto_reload_mihomo().await;
    state.build_snapshot()
}

#[tauri::command]
async fn undo_action(state: State<'_, Arc<AppRuntime>>) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let active = get_or_create_active_locked(&mut guard)?;
        guard.undo(&active)?;
    }
    state.maybe_auto_reload_mihomo().await;
    state.build_snapshot()
}

#[tauri::command]
async fn redo_action(state: State<'_, Arc<AppRuntime>>) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let active = get_or_create_active_locked(&mut guard)?;
        guard.redo(&active)?;
    }
    state.maybe_auto_reload_mihomo().await;
    state.build_snapshot()
}

#[tauri::command]
async fn test_nodes_latency(
    state: State<'_, Arc<AppRuntime>>,
    nodes: Vec<ProxyNode>,
) -> Result<HashMap<String, Option<u64>>, String> {
    if nodes.is_empty() {
        return Ok(HashMap::new());
    }

    let settings = state.settings_snapshot();
    let api_url = settings.mihomo_api_url.clone();
    let secret = settings.mihomo_secret.clone();
    let doh_url = settings.doh_url.clone();

    let mihomo_online = if !api_url.trim().is_empty() {
        mihomo::probe_mihomo_reachable(&api_url, &secret).await
    } else {
        false
    };

    let sem = Arc::new(Semaphore::new(32));
    let mut join_set = JoinSet::new();

    for node in nodes {
        let sem_clone = sem.clone();
        let api_c = api_url.clone();
        let sec_c = secret.clone();
        let doh_c = doh_url.clone();

        join_set.spawn(async move {
            let _permit = sem_clone.acquire_owned().await.ok();
            let has_relay = node
                .dialer_proxy
                .as_deref()
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);

            if mihomo_online {
                if let Ok(ms) = mihomo::test_mihomo_delay(&api_c, &sec_c, &node.name).await {
                    return (node.id, Some(ms));
                }
                // If node uses 2-hop relay and failed via Mihomo, only fallback to TCP if not mounted
                if has_relay {
                    let tcp = network::test_tcp_latency(&node.server, node.port, 3000, &doh_c).await;
                    return (node.id, tcp);
                }
            }

            let tcp = network::test_tcp_latency(&node.server, node.port, 3000, &doh_c).await;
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
async fn resolve_domain_ips(
    state: State<'_, Arc<AppRuntime>>,
    domain: String,
) -> Result<Vec<String>, String> {
    let doh_url = state.settings_snapshot().doh_url;
    network::resolve_domain_ips(&domain, &doh_url).await
}

#[tauri::command]
async fn convert_nodes_domain_to_ip(
    state: State<'_, Arc<AppRuntime>>,
    node_ids: Vec<String>,
    chosen_ip: Option<String>,
) -> Result<PoolSnapshot, String> {
    let (before, doh_url) = {
        let mut guard = state
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let active = get_or_create_active_locked(&mut guard)?;
        let doh = guard.load_settings().doh_url;
        (active, doh)
    };

    let explicit_ip = chosen_ip
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    if let Some(ref ip_str) = explicit_ip {
        let parsed = ip_str
            .parse::<std::net::IpAddr>()
            .map_err(|_| format!("无效的 IP 地址: {ip_str}"))?;
        if network::is_rejected_resolved_ip(&parsed) {
            return Err(format!("已拦截 Fake-IP 或保留地址: {ip_str}"));
        }
    }

    let target_ids: HashSet<String> = if node_ids.is_empty() {
        before
            .proxies
            .iter()
            .filter(|n| !network::is_ip_literal(&n.server))
            .map(|n| n.id.clone())
            .collect()
    } else {
        node_ids.into_iter().collect()
    };

    if target_ids.is_empty() {
        return state.build_snapshot();
    }

    let resolved_map: HashMap<String, String> = if let Some(ip_str) = explicit_ip {
        target_ids.iter().map(|id| (id.clone(), ip_str.clone())).collect()
    } else {
        let unique_domains: HashSet<String> = before
            .proxies
            .iter()
            .filter(|n| target_ids.contains(&n.id) && !network::is_ip_literal(&n.server))
            .map(|n| n.server.trim().to_string())
            .collect();

        let sem = Arc::new(Semaphore::new(12));
        let mut set = JoinSet::new();
        for dom in unique_domains {
            let sem_c = sem.clone();
            let doh_c = doh_url.clone();
            set.spawn(async move {
                let _permit = sem_c.acquire_owned().await.ok();
                let ip = network::resolve_domain_ips(&dom, &doh_c)
                    .await
                    .ok()
                    .and_then(|v| v.into_iter().next());
                (dom, ip)
            });
        }

        let mut domain_to_ip: HashMap<String, String> = HashMap::new();
        while let Some(Ok((dom, Some(ip)))) = set.join_next().await {
            domain_to_ip.insert(dom, ip);
        }

        let mut by_node_id = HashMap::new();
        for node in &before.proxies {
            if target_ids.contains(&node.id) {
                if let Some(ip) = domain_to_ip.get(node.server.trim()) {
                    by_node_id.insert(node.id.clone(), ip.clone());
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

    {
        let mut guard = state
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let saved = guard.save_profile(&updated)?;
        let after_compiled = engine::compile_config(&saved);
        guard.record_mutation(&before, &after_compiled);
    }

    state.maybe_auto_reload_mihomo().await;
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
            return Ok(list);
        }
    }
    if let Some(decoded) = uri_parser::try_decode_base64_subscription(trimmed) {
        let (mut list, _) = uri_parser::parse_batch_lenient(&decoded);
        for n in &mut list {
            n.source = NodeSource::Custom;
        }
        if !list.is_empty() {
            return Ok(list);
        }
    }
    engine::parse_nodes_from_yaml(trimmed, NodeSource::Custom, None)
}

#[tauri::command]
async fn update_settings(
    state: State<'_, Arc<AppRuntime>>,
    mut settings: DesktopSettings,
) -> Result<PoolSnapshot, String> {
    if settings.sub_port == 0 {
        settings.sub_port = 17890;
    }
    if settings.lan_token.trim().is_empty() {
        settings.lan_token = generate_lan_token();
    }
    if settings.doh_url.trim().is_empty() {
        settings.doh_url = "https://223.5.5.5/resolve".to_string();
    }

    {
        let guard = state
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        guard.save_settings(&settings)?;
    }

    state
        .sub_server
        .restart_or_ensure(settings.sub_port, settings.lan_share, state.inner().clone())
        .await?;

    state.build_snapshot()
}

#[tauri::command]
async fn reset_lan_token(state: State<'_, Arc<AppRuntime>>) -> Result<PoolSnapshot, String> {
    {
        let guard = state
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let mut settings = guard.load_settings();
        settings.lan_token = generate_lan_token();
        guard.save_settings(&settings)?;
    }
    state.build_snapshot()
}

#[tauri::command]
async fn detect_mihomo_controller(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<PoolSnapshot, String> {
    let info = mihomo::detect_mihomo_controller()
        .await
        .ok_or_else(|| "未探测到本机 Mihomo 控制器".to_string())?;

    {
        let guard = state
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let mut settings = guard.load_settings();
        settings.mihomo_api_url = info.api_url;
        settings.mihomo_secret = info.secret;
        guard.save_settings(&settings)?;
    }

    state.build_snapshot()
}

#[tauri::command]
async fn reload_mihomo_config(state: State<'_, Arc<AppRuntime>>) -> Result<u64, String> {
    let (api_url, secret, yaml_content, runtime_path) = {
        let guard = state
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        let settings = guard.load_settings();
        if settings.mihomo_api_url.trim().is_empty() {
            return Err("请先设置或自动探测 Mihomo 控制器地址".to_string());
        }
        let active = if !settings.active_profile_id.is_empty() {
            guard
                .load_profile(&settings.active_profile_id)
                .or_else(|| guard.load_all_profiles().into_iter().next())
        } else {
            guard.load_all_profiles().into_iter().next()
        }
        .ok_or_else(|| "当前没有可推送的活动配置".to_string())?;

        let compiled = engine::compile_config(&active);
        (
            settings.mihomo_api_url,
            settings.mihomo_secret,
            compiled,
            guard.runtime_yaml_path(),
        )
    };

    mihomo::reload_mihomo(&api_url, &secret, &yaml_content, &runtime_path).await
}

#[tauri::command]
async fn export_backup_base64(state: State<'_, Arc<AppRuntime>>) -> Result<String, String> {
    let guard = state
        .storage
        .lock()
        .map_err(|_| "存储锁异常".to_string())?;
    guard.export_backup_base64()
}

#[tauri::command]
async fn import_backup_base64(
    state: State<'_, Arc<AppRuntime>>,
    data_b64: String,
    merge: bool,
) -> Result<PoolSnapshot, String> {
    {
        let mut guard = state
            .storage
            .lock()
            .map_err(|_| "存储锁异常".to_string())?;
        guard.import_backup_base64(&data_b64, merge)?;

        let mut settings = guard.load_settings();
        let metas = guard.list_profiles();
        if !metas.iter().any(|m| m.id == settings.active_profile_id) {
            settings.active_profile_id = metas
                .first()
                .map(|m| m.id.clone())
                .unwrap_or_default();
            guard.save_settings(&settings)?;
        }
    }
    state.maybe_auto_reload_mihomo().await;
    state.build_snapshot()
}

#[tauri::command]
async fn is_portable_mode(state: State<'_, Arc<AppRuntime>>) -> Result<bool, String> {
    Ok(state.is_portable())
}

#[tauri::command]
async fn open_data_dir(state: State<'_, Arc<AppRuntime>>) -> Result<(), String> {
    let dir = state.data_dir_path();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败: {e}"))?;
    let clean_dir = std::fs::canonicalize(&dir)
        .map(crate::storage::strip_windows_verbatim)
        .unwrap_or_else(|_| crate::storage::strip_windows_verbatim(dir));

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(&clean_dir)
            .spawn()
            .map_err(|e| format!("打开配置目录失败: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&clean_dir)
            .spawn()
            .map_err(|e| format!("打开配置目录失败: {e}"))?;
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&clean_dir)
            .spawn()
            .map_err(|e| format!("打开配置目录失败: {e}"))?;
        Ok(())
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = clean_dir;
        Err("当前系统不支持自动打开目录".to_string())
    }
}

// ============================================================================
// Native System Tray & Application Bootstrap
// ============================================================================

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn setup_system_tray(app: &tauri::App, runtime: Arc<AppRuntime>) -> Result<(), Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(app, "show", "主界面", true, None::<&str>)?;
    let reload_item = MenuItem::with_id(app, "reload", "热重载内核", true, None::<&str>)?;
    let copy_sub_item = MenuItem::with_id(app, "copy_sub", "复制订阅链接", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&show_item, &reload_item, &copy_sub_item, &quit_item])?;

    let rt_for_menu = runtime;
    let mut builder = TrayIconBuilder::new()
        .tooltip("ConfigBox")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| match event.id.as_ref() {
            "show" => {
                show_main_window(app_handle);
            }
            "reload" => {
                let rt = rt_for_menu.clone();
                tauri::async_runtime::spawn(async move {
                    let settings = rt.settings_snapshot();
                    if !settings.mihomo_api_url.trim().is_empty() {
                        if let Some(sub) = rt.resolve_active() {
                            let path = rt.runtime_yaml_path();
                            let _ = mihomo::reload_mihomo(
                                &settings.mihomo_api_url,
                                &settings.mihomo_secret,
                                &sub.yaml_content,
                                &path,
                            )
                            .await;
                        }
                    }
                });
            }
            "copy_sub" => {
                let port = rt_for_menu.settings_snapshot().sub_port;
                let sub_url = format!("http://127.0.0.1:{port}/sub/active.yaml");
                copy_text_to_os_clipboard(&sub_url);
            }
            "quit" => {
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    let _tray = builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let runtime = Arc::new(AppRuntime::new());
    let runtime_setup = runtime.clone();
    let runtime_close = runtime.clone();

    tauri::Builder::default()
        .manage(runtime)
        .setup(move |app| {
            setup_system_tray(app, runtime_setup.clone())?;

            let rt_bg = runtime_setup.clone();
            tauri::async_runtime::spawn(async move {
                let settings = rt_bg.settings_snapshot();
                let _ = rt_bg
                    .sub_server
                    .restart_or_ensure(settings.sub_port, settings.lan_share, rt_bg.clone())
                    .await;
            });

            Ok(())
        })
        .on_window_event(move |window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let close_to_tray = runtime_close.settings_snapshot().close_to_tray;
                if close_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            select_profile,
            create_blank_profile,
            import_yaml,
            import_url,
            smart_paste,
            rename_profile,
            duplicate_profile,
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
            undo_action,
            redo_action,
            test_nodes_latency,
            resolve_domain_ips,
            convert_nodes_domain_to_ip,
            parse_raw_node_yaml,
            update_settings,
            reset_lan_token,
            detect_mihomo_controller,
            reload_mihomo_config,
            export_backup_base64,
            import_backup_base64,
            is_portable_mode,
            open_data_dir,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ConfigBox Desktop");
}
