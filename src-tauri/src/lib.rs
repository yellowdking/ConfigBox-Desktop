pub mod engine;
pub mod models;
pub mod network;
pub mod speedtest;
pub mod storage;
pub mod sub_server;
pub mod sync;
pub mod uri_parser;
pub mod web_server;
pub mod yaml_codec;

use crate::models::{
    new_short_id, now_millis, ConfigTemplate, DesktopSettings, ExternalSubscription,
    GroupOrchestrationMode, NodeSelectionMode, NodeSource, OutputSubscription, ProxyNode,
    RuleEntry, WorkspaceData, WorkspaceSnapshot,
};
use crate::speedtest::SpeedtestController;
use crate::storage::StorageManager;
use crate::sub_server::{ResolvedSubscription, SubServerController, SubscriptionProvider};
use crate::sync::{
    ConfigBoxSyncBundle, SyncApplyResponse, SyncBundleSummary, SyncController,
    SyncDirectSendResult, SyncFlowSession, SyncFlowStatus, SyncImportSummary, SyncInboxItem,
    SyncOverview, SyncPingInfo, SyncRelayStatus,
};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
#[cfg(feature = "desktop")]
use tauri::{AppHandle, Manager, State, WindowEvent};
use tokio::sync::{broadcast, Semaphore};
use tokio::task::JoinSet;

#[derive(Debug, Clone, serde::Serialize)]
pub struct RuntimeEvent {
    pub event: String,
    pub payload: serde_json::Value,
}

struct RuntimeStore {
    storage: StorageManager,
    workspace: WorkspaceData,
    settings: DesktopSettings,
    last_written_active_yaml: Option<(String, String)>,
}

impl RuntimeStore {
    fn from_storage(storage: StorageManager) -> Self {
        let (workspace, settings) = storage.load_or_migrate_v2();
        let mut store = Self {
            storage,
            workspace,
            settings,
            last_written_active_yaml: None,
        };
        if let Some(active_out) = store.resolve_active_output().cloned() {
            let compiled = engine::compile_output_subscription_with_templates(
                &active_out,
                &store.workspace.templates,
                &store.workspace.nodes,
            );
            store.sync_runtime_active_yaml(&active_out.id, &compiled);
        }
        store
    }

    fn reload_from_disk(&mut self) {
        let (workspace, settings) = self.storage.load_or_migrate_v2();
        self.workspace = workspace;
        self.settings = settings;
        self.last_written_active_yaml = None;
    }

    fn save_workspace(&mut self) -> Result<(), String> {
        self.storage.save_workspace(&self.workspace)
    }

    fn save_settings(&mut self, settings: &DesktopSettings) -> Result<(), String> {
        self.storage.save_settings(settings)?;
        self.settings = settings.clone();
        Ok(())
    }

    fn find_template(&self, template_id: &str) -> Option<&ConfigTemplate> {
        self.workspace
            .templates
            .iter()
            .find(|t| t.id == template_id)
    }

    fn resolve_active_output(&self) -> Option<&OutputSubscription> {
        if !self.settings.active_output_id.is_empty() {
            if let Some(found) = self
                .workspace
                .outputs
                .iter()
                .find(|o| o.id == self.settings.active_output_id)
            {
                return Some(found);
            }
        }
        self.workspace.outputs.first()
    }

    fn ensure_valid_active_output(&mut self) -> String {
        let valid = !self.settings.active_output_id.is_empty()
            && self
                .workspace
                .outputs
                .iter()
                .any(|o| o.id == self.settings.active_output_id);
        if valid {
            return self.settings.active_output_id.clone();
        }
        let next = self
            .workspace
            .outputs
            .first()
            .map(|o| o.id.clone())
            .unwrap_or_default();
        if self.settings.active_output_id != next {
            self.settings.active_output_id = next.clone();
            let _ = self.storage.save_settings(&self.settings);
        }
        next
    }

    fn sync_runtime_active_yaml(&mut self, active_id: &str, compiled_yaml: &str) {
        if compiled_yaml.is_empty() {
            return;
        }
        if self
            .last_written_active_yaml
            .as_ref()
            .is_some_and(|(id, yaml)| id == active_id && yaml == compiled_yaml)
        {
            return;
        }
        let runtime_yaml_path = self.storage.runtime_yaml_path();
        if std::fs::read_to_string(&runtime_yaml_path).ok().as_deref() == Some(compiled_yaml) {
            self.last_written_active_yaml =
                Some((active_id.to_string(), compiled_yaml.to_string()));
            return;
        }
        if crate::storage::write_text_atomic(&runtime_yaml_path, compiled_yaml).is_ok() {
            self.last_written_active_yaml =
                Some((active_id.to_string(), compiled_yaml.to_string()));
        }
    }
}

pub struct AppRuntime {
    store: Mutex<RuntimeStore>,
    sub_server: SubServerController,
    speedtest: SpeedtestController,
    sync: SyncController,
    events_tx: broadcast::Sender<RuntimeEvent>,
    web_mode_port: Option<u16>,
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
        Self::with_storage_and_web_port(storage, None)
    }

    pub fn new_web_server(storage: StorageManager, port: u16) -> Self {
        Self::with_storage_and_web_port(storage, Some(port))
    }

    fn with_storage_and_web_port(storage: StorageManager, web_mode_port: Option<u16>) -> Self {
        let (events_tx, _) = broadcast::channel(256);
        let sync_tx = events_tx.clone();
        let sync = SyncController::with_event_callback(Arc::new(move |ev_name, data| {
            let _ = sync_tx.send(RuntimeEvent {
                event: ev_name.to_string(),
                payload: data,
            });
        }));
        Self {
            store: Mutex::new(RuntimeStore::from_storage(storage)),
            sub_server: SubServerController::new(),
            speedtest: SpeedtestController::new(),
            sync,
            events_tx,
            web_mode_port,
        }
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<RuntimeEvent> {
        self.events_tx.subscribe()
    }

    pub fn emit_event(&self, event: &str, payload: serde_json::Value) {
        let _ = self.events_tx.send(RuntimeEvent {
            event: event.to_string(),
            payload,
        });
    }

    pub fn shutdown(&self) {
        self.speedtest.cancel();
        self.sync.shutdown_blocking();
    }

    pub fn is_web_mode(&self) -> bool {
        self.web_mode_port.is_some()
    }

    fn compile_resolved_subscription(
        guard: &RuntimeStore,
        output: &OutputSubscription,
    ) -> ResolvedSubscription {
        let yaml_content = engine::compile_output_subscription_with_templates(
            output,
            &guard.workspace.templates,
            &guard.workspace.nodes,
        );
        let eligible = engine::resolve_output_nodes(output, &guard.workspace.nodes);
        let sub_ids: HashSet<&str> = eligible
            .iter()
            .filter_map(|n| n.subscription_id.as_deref())
            .collect();
        let userinfo = if sub_ids.len() == 1 {
            let sid = *sub_ids.iter().next().unwrap();
            guard
                .workspace
                .external_subscriptions
                .iter()
                .find(|s| s.id == sid)
                .map(|s| s.userinfo.clone())
                .unwrap_or_default()
        } else if guard.workspace.external_subscriptions.len() == 1 {
            guard.workspace.external_subscriptions[0].userinfo.clone()
        } else {
            String::new()
        };

        ResolvedSubscription {
            profile_name: output.name.clone(),
            yaml_content,
            subscription_userinfo: userinfo,
        }
    }

    pub fn export_sync_bundle(&self, scope: &str) -> Result<(String, SyncBundleSummary), String> {
        let guard = self
            .store
            .lock()
            .map_err(|_| "存储状态锁异常".to_string())?;
        let active_id = guard
            .resolve_active_output()
            .map(|o| o.id.clone())
            .unwrap_or_default();

        let export_ws = if scope.trim().eq_ignore_ascii_case("active") {
            let active_out = guard
                .resolve_active_output()
                .cloned()
                .ok_or_else(|| "当前无可用订阅".to_string())?;
            let tpl_opt = guard.find_template(&active_out.template_id).cloned();
            let mut used_nodes = engine::resolve_output_nodes(&active_out, &guard.workspace.nodes);
            let used_sub_ids: HashSet<String> = used_nodes
                .iter()
                .filter_map(|n| n.subscription_id.clone())
                .collect();
            if used_nodes.is_empty() && guard.workspace.nodes.is_empty() {
                used_nodes = Vec::new();
            }
            let used_subs: Vec<ExternalSubscription> = guard
                .workspace
                .external_subscriptions
                .iter()
                .filter(|s| used_sub_ids.contains(&s.id))
                .cloned()
                .collect();
            WorkspaceData {
                schema_version: 2,
                nodes: used_nodes,
                external_subscriptions: used_subs,
                templates: tpl_opt.into_iter().collect(),
                outputs: vec![active_out],
            }
        } else {
            if guard.workspace.outputs.is_empty()
                && guard.workspace.nodes.is_empty()
                && guard.workspace.templates.is_empty()
            {
                return Err("当前工作区为空".to_string());
            }
            guard.workspace.clone()
        };

        let exported_at = crate::sync::now_rfc3339_utc();
        let output_names: Vec<String> = export_ws.outputs.iter().map(|o| o.name.clone()).collect();
        let node_count = export_ws.nodes.len();
        let template_count = export_ws.templates.len();
        let output_count = export_ws.outputs.len();

        let bundle = ConfigBoxSyncBundle {
            schema_version: 2,
            exported_at: exported_at.clone(),
            source_platform: crate::sync::current_sync_platform().to_string(),
            source_device: String::new(),
            active_profile_id: String::new(),
            profiles: Vec::new(),
            active_output_id: active_id,
            workspace: Some(export_ws),
        };
        let bundle_json = serde_json::to_string(&bundle)
            .map_err(|e| format!("编码同步数据失败: {e}"))?;
        let summary = SyncBundleSummary {
            profile_count: output_count,
            profile_names: output_names,
            exported_at,
            source_device: String::new(),
            bundle_schema_version: 2,
            node_count,
            template_count,
            output_count,
        };
        Ok((bundle_json, summary))
    }

    pub fn import_sync_bundle(
        &self,
        bundle_json: &str,
        mode: &str,
    ) -> Result<SyncImportSummary, String> {
        let bundle = crate::sync::decode_sync_bundle(bundle_json)?;
        let clean_mode = if mode.trim().eq_ignore_ascii_case("overwrite") {
            "overwrite"
        } else {
            "merge"
        };

        let (incoming_ws, incoming_active_id) = if bundle.schema_version == 2 {
            if let Some(ws) = bundle.workspace {
                (
                    crate::sync::sanitize_incoming_workspace(ws),
                    bundle.active_output_id,
                )
            } else {
                let sanitized = crate::sync::sanitize_incoming_profiles(bundle.profiles);
                engine::migrate_v1_profiles_to_v2(&sanitized, &bundle.active_profile_id)
            }
        } else {
            let sanitized = crate::sync::sanitize_incoming_profiles(bundle.profiles);
            engine::migrate_v1_profiles_to_v2(&sanitized, &bundle.active_profile_id)
        };

        let mut guard = self
            .store
            .lock()
            .map_err(|_| "存储状态锁异常".to_string())?;

        let mut nodes_added = 0usize;
        let mut nodes_updated = 0usize;
        let mut templates_added = 0usize;
        let mut templates_updated = 0usize;
        let mut outputs_added = 0usize;
        let mut outputs_updated = 0usize;

        if clean_mode == "overwrite" {
            let old_node_names: HashSet<String> = guard
                .workspace
                .nodes
                .iter()
                .map(|n| n.name.clone())
                .collect();
            let old_tpl_ids: HashSet<String> = guard
                .workspace
                .templates
                .iter()
                .map(|t| t.id.clone())
                .collect();
            let old_out_ids: HashSet<String> = guard
                .workspace
                .outputs
                .iter()
                .map(|o| o.id.clone())
                .collect();

            for n in &incoming_ws.nodes {
                if old_node_names.contains(&n.name) {
                    nodes_updated += 1;
                } else {
                    nodes_added += 1;
                }
            }
            for t in &incoming_ws.templates {
                if old_tpl_ids.contains(&t.id) {
                    templates_updated += 1;
                } else {
                    templates_added += 1;
                }
            }
            for o in &incoming_ws.outputs {
                if old_out_ids.contains(&o.id) {
                    outputs_updated += 1;
                } else {
                    outputs_added += 1;
                }
            }

            guard.workspace = incoming_ws;
            if guard.workspace.templates.is_empty() {
                guard.workspace.templates = engine::default_starter_templates();
            }
            if guard.workspace.outputs.is_empty() {
                guard.workspace.outputs = engine::default_workspace_data().outputs;
            }

            let mut settings = guard.settings.clone();
            if guard
                .workspace
                .outputs
                .iter()
                .any(|o| o.id == incoming_active_id)
            {
                settings.active_output_id = incoming_active_id;
            } else {
                settings.active_output_id = guard
                    .workspace
                    .outputs
                    .first()
                    .map(|o| o.id.clone())
                    .unwrap_or_default();
            }
            guard.save_workspace()?;
            guard.save_settings(&settings)?;
        } else {
            // Merge External Subscriptions
            for sub in incoming_ws.external_subscriptions {
                if let Some(existing) = guard
                    .workspace
                    .external_subscriptions
                    .iter_mut()
                    .find(|s| s.id == sub.id || (!s.url.is_empty() && s.url == sub.url))
                {
                    *existing = sub;
                } else {
                    guard.workspace.external_subscriptions.push(sub);
                }
            }

            // Merge Nodes
            let mut existing_names: HashSet<String> = guard
                .workspace
                .nodes
                .iter()
                .map(|n| n.name.clone())
                .collect();
            for node in incoming_ws.nodes {
                if let Some(existing) = guard
                    .workspace
                    .nodes
                    .iter_mut()
                    .find(|g| {
                        g.name == node.name
                            && g.proxy_type.eq_ignore_ascii_case(&node.proxy_type)
                            && g.server.eq_ignore_ascii_case(&node.server)
                            && g.port == node.port
                    })
                {
                    *existing = node;
                    nodes_updated += 1;
                } else {
                    let unique = engine::ensure_unique_node_name(&node, &existing_names);
                    existing_names.insert(unique.name.clone());
                    guard.workspace.nodes.push(unique);
                    nodes_added += 1;
                }
            }

            // Merge Templates
            for tpl in incoming_ws.templates {
                if let Some(existing) = guard
                    .workspace
                    .templates
                    .iter_mut()
                    .find(|t| t.id == tpl.id)
                {
                    *existing = tpl;
                    templates_updated += 1;
                } else {
                    guard.workspace.templates.push(tpl);
                    templates_added += 1;
                }
            }

            // Merge Outputs
            for out in incoming_ws.outputs {
                if let Some(existing) = guard
                    .workspace
                    .outputs
                    .iter_mut()
                    .find(|o| o.id == out.id)
                {
                    *existing = out;
                    outputs_updated += 1;
                } else {
                    guard.workspace.outputs.push(out);
                    outputs_added += 1;
                }
            }

            let ws = &mut guard.workspace;
            for sub in &mut ws.external_subscriptions {
                sub.node_count = ws
                    .nodes
                    .iter()
                    .filter(|n| n.subscription_id.as_deref() == Some(sub.id.as_str()))
                    .count();
            }

            guard.ensure_valid_active_output();
            guard.save_workspace()?;
        }

        let total_outputs = guard.workspace.outputs.len();
        Ok(SyncImportSummary {
            mode: clean_mode.to_string(),
            profiles_added: outputs_added,
            profiles_updated: outputs_updated,
            total_profiles: total_outputs,
            nodes_added,
            nodes_updated,
            templates_added,
            templates_updated,
            outputs_added,
            outputs_updated,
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
            .map(|s| s.settings.clone())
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
        if guard.settings.sub_port != port {
            let mut next = guard.settings.clone();
            next.sub_port = port;
            guard.save_settings(&next)?;
        }
        Ok(())
    }

    pub fn build_snapshot(&self) -> Result<WorkspaceSnapshot, String> {
        let mut guard = self
            .store
            .lock()
            .map_err(|_| "存储状态锁异常".to_string())?;

        let data_dir = guard.storage.data_dir_string();
        let active_output_id = guard.ensure_valid_active_output();

        let mut compiled_node_counts: HashMap<String, usize> =
            HashMap::with_capacity(guard.workspace.outputs.len());
        for out in &guard.workspace.outputs {
            let cnt = engine::resolve_output_nodes(out, &guard.workspace.nodes).len();
            compiled_node_counts.insert(out.id.clone(), cnt);
        }

        let compiled_yaml = if let Some(active_out) = guard.resolve_active_output().cloned() {
            let yaml = engine::compile_output_subscription_with_templates(
                &active_out,
                &guard.workspace.templates,
                &guard.workspace.nodes,
            );
            guard.sync_runtime_active_yaml(&active_out.id, &yaml);
            yaml
        } else {
            String::new()
        };

        let settings = guard.settings.clone();
        let workspace = guard.workspace.clone();
        drop(guard);

        let (sub_server_running, sub_port) = if let Some(port) = self.web_mode_port {
            (true, port)
        } else {
            let running = self.sub_server.is_running();
            let port = if running {
                self.sub_server.bound_port()
            } else {
                settings.sub_port
            };
            (running, port)
        };

        Ok(WorkspaceSnapshot {
            nodes: workspace.nodes,
            external_subscriptions: workspace.external_subscriptions,
            templates: workspace.templates,
            outputs: workspace.outputs,
            active_output_id,
            compiled_yaml,
            compiled_node_counts,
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
        let output = guard.resolve_active_output()?;
        Some(Self::compile_resolved_subscription(&guard, output))
    }

    fn resolve_by_key(&self, raw_key: &str) -> Option<ResolvedSubscription> {
        let key = raw_key.trim();
        let stem = key
            .strip_suffix(".yaml")
            .or_else(|| key.strip_suffix(".yml"))
            .unwrap_or(key);

        let guard = self.store.lock().ok()?;
        let matched = guard.workspace.outputs.iter().find(|o| {
            o.id == key
                || o.id == stem
                || (!o.alias.trim().is_empty()
                    && (o.alias.eq_ignore_ascii_case(key)
                        || o.alias.eq_ignore_ascii_case(stem)))
                || o.name == key
                || o.name == stem
        })?;

        Some(Self::compile_resolved_subscription(&guard, matched))
    }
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

fn node_matches_keys(node: &ProxyNode, keys: &HashSet<&str>) -> bool {
    keys.contains(node.id.as_str())
        || keys.contains(node.name.as_str())
        || keys.contains(node.name.trim())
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
// Shared Runtime Commands (used by both Tauri Desktop IPC and Web HTTP RPC)
// ============================================================================

impl AppRuntime {
    pub async fn cmd_get_snapshot(self: &Arc<Self>) -> Result<WorkspaceSnapshot, String> {
        if self.web_mode_port.is_none() {
            let settings = self.settings_snapshot();
            if settings.sub_running {
                if let Ok(bound_port) = self
                    .sub_server
                    .start_or_restart(settings.sub_port, self.clone())
                    .await
                {
                    if bound_port != settings.sub_port {
                        let _ = self.update_bound_sub_port(bound_port);
                    }
                }
            } else if self.sub_server.is_running() {
                self.sub_server.stop().await;
            }
        }
        self.build_snapshot()
    }

    pub async fn cmd_select_output(&self, output_id: String) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            if !guard.workspace.outputs.iter().any(|o| o.id == output_id) {
                return Err("目标订阅不存在".to_string());
            }
            let mut settings = guard.settings.clone();
            settings.active_output_id = output_id;
            guard.save_settings(&settings)?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_import_nodes_raw(
        &self,
        raw_text: String,
        tags: Vec<String>,
    ) -> Result<WorkspaceSnapshot, String> {
        let trimmed = raw_text.trim();
        if trimmed.is_empty() {
            return Err("请输入节点链接或 Clash YAML".to_string());
        }
        let (mut parsed, _) = match engine::parse_subscription_nodes(trimmed, None, "") {
            Ok(res) => res,
            Err(_) => (
                engine::parse_nodes_from_yaml(trimmed, NodeSource::Custom, None)?,
                0,
            ),
        };
        if parsed.is_empty() {
            return Err("未识别到有效节点".to_string());
        }
        for n in &mut parsed {
            n.source = NodeSource::Custom;
            n.subscription_id = None;
        }
        let effective_tags = if tags.iter().all(|t| t.trim().is_empty()) {
            vec!["手动输入".to_string()]
        } else {
            tags
        };

        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            engine::add_nodes_to_workspace(&mut guard.workspace, parsed, &effective_tags);
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_update_global_node(
        &self,
        node: ProxyNode,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            let idx = guard
                .workspace
                .nodes
                .iter()
                .position(|n| n.id == node.id)
                .ok_or_else(|| "目标节点不存在".to_string())?;
            let old_name = guard.workspace.nodes[idx].name.clone();
            let new_name = node.name.trim().to_string();
            if new_name.is_empty() {
                return Err("节点名称不能为空".to_string());
            }
            if new_name != old_name
                && guard
                    .workspace
                    .nodes
                    .iter()
                    .enumerate()
                    .any(|(i, n)| i != idx && n.name == new_name)
            {
                return Err(format!("节点名称「{new_name}」已存在"));
            }

            let mut updated = node.clone();
            updated.id = engine::deterministic_node_id(&new_name);
            updated.name = new_name.clone();
            guard.workspace.nodes[idx] = updated;

            if old_name != new_name {
                for n in &mut guard.workspace.nodes {
                    if n.dialer_proxy.as_deref() == Some(old_name.as_str()) {
                        *n = engine::update_node_basic_fields(
                            n,
                            &n.name,
                            &n.server,
                            n.port,
                            n.udp,
                            Some(new_name.clone()),
                        );
                    }
                }
                for tpl in &mut guard.workspace.templates {
                    for g in &mut tpl.proxy_groups {
                        for m in &mut g.proxies {
                            if m == &old_name {
                                *m = new_name.clone();
                            }
                        }
                    }
                }
                for out in &mut guard.workspace.outputs {
                    for nid in &mut out.selected_node_ids {
                        if nid == &node.id {
                            *nid = engine::deterministic_node_id(&new_name);
                        }
                    }
                    for g in &mut out.custom_groups {
                        for m in &mut g.proxies {
                            if m == &old_name {
                                *m = new_name.clone();
                            }
                        }
                    }
                }
            }

            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_rename_global_node(
        &self,
        node_id: String,
        new_name: String,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            engine::rename_global_node_cascade(&mut guard.workspace, &node_id, &new_name)?;
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_delete_global_nodes(
        &self,
        node_ids: Vec<String>,
    ) -> Result<WorkspaceSnapshot, String> {
        if node_ids.is_empty() {
            return self.build_snapshot();
        }
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            engine::delete_global_nodes_cascade(&mut guard.workspace, &node_ids);
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_reorder_global_nodes(
        &self,
        ordered_ids: Vec<String>,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            let rank: HashMap<&str, usize> = ordered_ids
                .iter()
                .enumerate()
                .map(|(i, id)| (id.as_str(), i))
                .collect();
            let mut indexed: Vec<(usize, usize, ProxyNode)> = guard
                .workspace
                .nodes
                .drain(..)
                .enumerate()
                .map(|(orig, n)| {
                    let r = rank.get(n.id.as_str()).copied().unwrap_or(usize::MAX);
                    (r, orig, n)
                })
                .collect();
            indexed.sort_by_key(|(r, orig, _)| (*r, *orig));
            guard.workspace.nodes = indexed.into_iter().map(|(_, _, n)| n).collect();
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_reorder_nodes_by_tags(
        &self,
        tag_order: Vec<String>,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            engine::reorder_nodes_by_tag_order(&mut guard.workspace, &tag_order);
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_batch_tag_nodes(
        &self,
        node_ids: Vec<String>,
        tags: Vec<String>,
        mode: String,
    ) -> Result<WorkspaceSnapshot, String> {
        let target_ids: HashSet<&str> = node_ids.iter().map(String::as_str).collect();
        let clean_tags: Vec<String> = tags
            .into_iter()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect();
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            for n in &mut guard.workspace.nodes {
                if !target_ids.contains(n.id.as_str()) {
                    continue;
                }
                match mode.as_str() {
                    "replace" => {
                        n.tags = clean_tags.clone();
                    }
                    "remove" => {
                        let rm: HashSet<&str> = clean_tags.iter().map(String::as_str).collect();
                        n.tags.retain(|t| !rm.contains(t.as_str()));
                    }
                    _ => {
                        let mut seen: HashSet<String> = n.tags.iter().cloned().collect();
                        for t in &clean_tags {
                            if seen.insert(t.clone()) {
                                n.tags.push(t.clone());
                            }
                        }
                    }
                }
            }
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_batch_rename_nodes(
        &self,
        node_ids: Vec<String>,
        prefix: String,
        find_text: String,
        replace_text: String,
    ) -> Result<WorkspaceSnapshot, String> {
        let target_ids: HashSet<String> = node_ids.into_iter().collect();
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            let ids_in_order: Vec<String> = guard
                .workspace
                .nodes
                .iter()
                .filter(|n| target_ids.contains(&n.id))
                .map(|n| n.id.clone())
                .collect();

            for id in ids_in_order {
                let Some(cur_name) = guard
                    .workspace
                    .nodes
                    .iter()
                    .find(|n| n.id == id)
                    .map(|n| n.name.clone())
                else {
                    continue;
                };
                let mut next_name = cur_name.clone();
                if !find_text.is_empty() {
                    next_name = next_name.replace(&find_text, &replace_text);
                }
                if !prefix.is_empty() && !next_name.starts_with(&prefix) {
                    next_name = format!("{prefix}{next_name}");
                }
                next_name = next_name.trim().to_string();
                if !next_name.is_empty() && next_name != cur_name {
                    let _ = engine::rename_global_node_cascade(&mut guard.workspace, &id, &next_name);
                }
            }
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_batch_bind_relay(
        &self,
        node_ids: Vec<String>,
        entry_proxy: Option<String>,
    ) -> Result<WorkspaceSnapshot, String> {
        let exit_ids: HashSet<String> = node_ids.into_iter().collect();
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            guard.workspace.nodes = engine::apply_dialer_proxy(
                &guard.workspace.nodes,
                &exit_ids,
                entry_proxy.as_deref(),
            );
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn get_snapshot(state: State<'_, Arc<AppRuntime>>) -> Result<WorkspaceSnapshot, String> {
    state.inner().cmd_get_snapshot().await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn select_output(
    state: State<'_, Arc<AppRuntime>>,
    output_id: String,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_select_output(output_id).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn import_nodes_raw(
    state: State<'_, Arc<AppRuntime>>,
    raw_text: String,
    tags: Vec<String>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_import_nodes_raw(raw_text, tags).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn update_global_node(
    state: State<'_, Arc<AppRuntime>>,
    node: ProxyNode,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_update_global_node(node).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn rename_global_node(
    state: State<'_, Arc<AppRuntime>>,
    node_id: String,
    new_name: String,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_rename_global_node(node_id, new_name).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn delete_global_nodes(
    state: State<'_, Arc<AppRuntime>>,
    node_ids: Vec<String>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_delete_global_nodes(node_ids).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn reorder_global_nodes(
    state: State<'_, Arc<AppRuntime>>,
    ordered_ids: Vec<String>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_reorder_global_nodes(ordered_ids).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn reorder_nodes_by_tags(
    state: State<'_, Arc<AppRuntime>>,
    tag_order: Vec<String>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_reorder_nodes_by_tags(tag_order).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn batch_tag_nodes(
    state: State<'_, Arc<AppRuntime>>,
    node_ids: Vec<String>,
    tags: Vec<String>,
    mode: String,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_batch_tag_nodes(node_ids, tags, mode).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn batch_rename_nodes(
    state: State<'_, Arc<AppRuntime>>,
    node_ids: Vec<String>,
    prefix: String,
    find_text: String,
    replace_text: String,
) -> Result<WorkspaceSnapshot, String> {
    state
        .cmd_batch_rename_nodes(node_ids, prefix, find_text, replace_text)
        .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn batch_bind_relay(
    state: State<'_, Arc<AppRuntime>>,
    node_ids: Vec<String>,
    entry_proxy: Option<String>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_batch_bind_relay(node_ids, entry_proxy).await
}

pub async fn convert_nodes_domains_with_resolver<F, Fut>(
    nodes: &[ProxyNode],
    node_ids: &[String],
    chosen_ip: Option<&str>,
    resolver: F,
) -> Result<Option<Vec<ProxyNode>>, String>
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

    if select_all_domains && !nodes.iter().any(|n| is_target_node(n)) {
        return Ok(None);
    }

    let resolved_map: HashMap<String, String> = if let Some(ip_str) = explicit_ip {
        nodes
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

        let unique_domains: HashSet<String> = nodes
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
        for node in nodes {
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

    let next_nodes: Vec<ProxyNode> = nodes
        .iter()
        .map(|node| {
            if let Some(ip) = resolved_map.get(&node.id) {
                engine::replace_node_server_with_ip(node, ip)
            } else {
                node.clone()
            }
        })
        .collect();

    Ok(Some(next_nodes))
}

pub fn restore_nodes_domain_in_slice(
    nodes: &[ProxyNode],
    node_ids: &[String],
) -> Result<Option<Vec<ProxyNode>>, String> {
    let target_keys: HashSet<&str> = node_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();

    let restore_all = target_keys.is_empty();
    let mut restored_count = 0usize;

    let next_nodes: Vec<ProxyNode> = nodes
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

    Ok(Some(next_nodes))
}

impl AppRuntime {
    pub async fn cmd_resolve_domain_ips(&self, domain: String) -> Result<Vec<String>, String> {
        network::resolve_domain_ips(&domain, network::DEFAULT_DOH_URL).await
    }

    pub async fn cmd_convert_nodes_domain_to_ip(
        &self,
        node_ids: Vec<String>,
        chosen_ip: Option<String>,
    ) -> Result<WorkspaceSnapshot, String> {
        let snapshot_nodes = {
            let guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            guard.workspace.nodes.clone()
        };

        let updated_opt = convert_nodes_domains_with_resolver(
            &snapshot_nodes,
            &node_ids,
            chosen_ip.as_deref(),
            |dom| async move { network::resolve_domain_ips(&dom, network::DEFAULT_DOH_URL).await },
        )
        .await?;

        if let Some(next_nodes) = updated_opt {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            let by_id: HashMap<String, ProxyNode> =
                next_nodes.into_iter().map(|n| (n.id.clone(), n)).collect();
            for node in &mut guard.workspace.nodes {
                if let Some(updated) = by_id.get(&node.id) {
                    *node = updated.clone();
                }
            }
            guard.save_workspace()?;
        }

        self.build_snapshot()
    }

    pub async fn cmd_restore_nodes_domain(
        &self,
        node_ids: Vec<String>,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            if let Some(next_nodes) =
                restore_nodes_domain_in_slice(&guard.workspace.nodes, &node_ids)?
            {
                guard.workspace.nodes = next_nodes;
                guard.save_workspace()?;
            }
        }
        self.build_snapshot()
    }

    pub async fn cmd_parse_raw_node_yaml(
        &self,
        raw_yaml: String,
    ) -> Result<Vec<ProxyNode>, String> {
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

    pub async fn cmd_export_nodes_uris(
        &self,
        nodes: Vec<ProxyNode>,
    ) -> Result<Vec<String>, String> {
        Ok(uri_parser::nodes_to_uri_list(&nodes))
    }

    pub async fn cmd_patch_node_raw_yaml(
        &self,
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

    pub async fn cmd_upsert_external_subscription(
        &self,
        mut sub: ExternalSubscription,
        fetch_now: Option<bool>,
    ) -> Result<WorkspaceSnapshot, String> {
        let clean_url = sub.url.trim().to_string();
        if clean_url.is_empty() {
            return Err("请输入订阅链接".to_string());
        }
        sub.url = clean_url.clone();
        if sub.id.trim().is_empty() {
            sub.id = new_short_id();
        }
        if sub.name.trim().is_empty() {
            sub.name = url::Url::parse(&clean_url)
                .ok()
                .and_then(|u| u.host_str().map(str::to_string))
                .unwrap_or_else(|| "外部订阅".to_string());
        }
        if sub.tag.trim().is_empty() {
            sub.tag = sub.name.clone();
        }

        let fetched = if fetch_now.unwrap_or(true) {
            Some(network::fetch_subscription(&clean_url).await?)
        } else {
            None
        };

        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            if let Some((raw_content, userinfo_opt)) = fetched {
                if let Some(ui) = userinfo_opt {
                    sub.userinfo = ui;
                }
                engine::apply_external_subscription(&mut guard.workspace, &sub, &raw_content)?;
            } else if let Some(slot) = guard
                .workspace
                .external_subscriptions
                .iter_mut()
                .find(|s| s.id == sub.id)
            {
                *slot = sub;
            } else {
                guard.workspace.external_subscriptions.push(sub);
            }
            guard.save_workspace()?;
        }

        self.build_snapshot()
    }

    pub async fn cmd_refresh_external_subscription(
        &self,
        sub_id: String,
    ) -> Result<WorkspaceSnapshot, String> {
        let mut sub = {
            let guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            guard
                .workspace
                .external_subscriptions
                .iter()
                .find(|s| s.id == sub_id)
                .cloned()
                .ok_or_else(|| "外部订阅不存在".to_string())?
        };

        let (raw_content, userinfo_opt) = network::fetch_subscription(&sub.url).await?;
        if let Some(ui) = userinfo_opt {
            sub.userinfo = ui;
        }

        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            engine::apply_external_subscription(&mut guard.workspace, &sub, &raw_content)?;
            guard.save_workspace()?;
        }

        self.build_snapshot()
    }

    pub async fn cmd_refresh_all_external_subscriptions(
        &self,
    ) -> Result<WorkspaceSnapshot, String> {
        let subs = {
            let guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            guard.workspace.external_subscriptions.clone()
        };
        if subs.is_empty() {
            return self.build_snapshot();
        }

        let mut fetched_list = Vec::new();
        for mut sub in subs {
            if let Ok((raw_content, userinfo_opt)) = network::fetch_subscription(&sub.url).await {
                if let Some(ui) = userinfo_opt {
                    sub.userinfo = ui;
                }
                fetched_list.push((sub, raw_content));
            }
        }

        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            for (sub, raw_content) in fetched_list {
                let _ = engine::apply_external_subscription(&mut guard.workspace, &sub, &raw_content);
            }
            guard.save_workspace()?;
        }

        self.build_snapshot()
    }

    pub async fn cmd_delete_external_subscription(
        &self,
        sub_id: String,
        remove_nodes: bool,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            engine::remove_external_subscription(&mut guard.workspace, &sub_id, remove_nodes);
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_create_template_from_preset(
        &self,
        preset_id: String,
        name: Option<String>,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            let now = now_millis();
            let mut tpl = if preset_id == "blank" {
                ConfigTemplate {
                    id: new_short_id(),
                    name: "空白模板".to_string(),
                    base_config_yaml: "mixed-port: 7890\nallow-lan: false\nmode: rule\nlog-level: info\nipv6: true\n".to_string(),
                    proxy_groups: vec![engine::build_proxy_group(
                        None,
                        "🚀 节点选择",
                        "select",
                        vec!["DIRECT".to_string()],
                        None,
                        None,
                        None,
                        true,
                    )],
                    rules: vec![
                        RuleEntry::new("GEOIP", "LAN", "DIRECT", true),
                        RuleEntry::new("GEOIP", "CN", "DIRECT", false),
                        RuleEntry::new("MATCH", "", "🚀 节点选择", false),
                    ],
                    rule_providers_yaml: String::new(),
                    created_at: now,
                    updated_at: now,
                }
            } else {
                let starters = engine::default_starter_templates();
                let mut found = starters
                    .iter()
                    .find(|t| t.id == preset_id)
                    .cloned()
                    .unwrap_or_else(|| starters[0].clone());
                found.id = new_short_id();
                found.created_at = now;
                found.updated_at = now;
                found
            };

            if let Some(custom_name) = name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                tpl.name = custom_name.to_string();
            }
            guard.workspace.templates.push(tpl);
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_import_template_yaml(
        &self,
        name: String,
        raw_yaml: String,
        also_import_nodes: bool,
        node_tag: Option<String>,
    ) -> Result<WorkspaceSnapshot, String> {
        let clean_name = if name.trim().is_empty() {
            "导入模板"
        } else {
            name.trim()
        };
        let (tpl, nodes) = engine::parse_yaml_as_template(clean_name, &raw_yaml)?;
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            if also_import_nodes && !nodes.is_empty() {
                let tag = node_tag
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(clean_name)
                    .to_string();
                engine::add_nodes_to_workspace(&mut guard.workspace, nodes, &[tag]);
            }
            guard.workspace.templates.push(tpl);
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_save_template(
        &self,
        mut template: ConfigTemplate,
    ) -> Result<WorkspaceSnapshot, String> {
        if template.name.trim().is_empty() {
            return Err("模板名称不能为空".to_string());
        }
        template.name = template.name.trim().to_string();
        template.updated_at = now_millis();
        if template.id.trim().is_empty() {
            template.id = new_short_id();
        }
        if template.created_at <= 0 {
            template.created_at = template.updated_at;
        }
        template.proxy_groups = engine::normalize_proxy_groups(&template.proxy_groups);

        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            if let Some(slot) = guard
                .workspace
                .templates
                .iter_mut()
                .find(|t| t.id == template.id)
            {
                *slot = template;
            } else {
                guard.workspace.templates.push(template);
            }
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_duplicate_template(
        &self,
        template_id: String,
        new_name: Option<String>,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            let orig = guard
                .find_template(&template_id)
                .cloned()
                .ok_or_else(|| "模板不存在".to_string())?;
            let now = now_millis();
            let copy_name = new_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("{} 副本", orig.name));
            let copy = ConfigTemplate {
                id: new_short_id(),
                name: copy_name,
                created_at: now,
                updated_at: now,
                ..orig
            };
            guard.workspace.templates.push(copy);
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_delete_template(
        &self,
        template_id: String,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            if guard.workspace.templates.len() <= 1 {
                return Err("至少保留一个模板".to_string());
            }
            guard.workspace.templates.retain(|t| t.id != template_id);
            let fallback_id = guard
                .workspace
                .templates
                .first()
                .map(|t| t.id.clone())
                .unwrap_or_default();
            for out in &mut guard.workspace.outputs {
                if out.template_id == template_id {
                    out.template_id = fallback_id.clone();
                }
            }
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_import_full_clash_url(
        &self,
        url: String,
        name: Option<String>,
        also_create_template: bool,
        also_create_output: bool,
    ) -> Result<WorkspaceSnapshot, String> {
        let clean_url = url.trim().to_string();
        if clean_url.is_empty() {
            return Err("请输入订阅链接".to_string());
        }
        let (raw_body, userinfo_opt) = network::fetch_subscription(&clean_url).await?;
        let derived_name = name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                url::Url::parse(&clean_url)
                    .ok()
                    .and_then(|u| u.host_str().map(str::to_string))
            })
            .unwrap_or_else(|| "订阅配置".to_string());

        let sub = ExternalSubscription {
            id: new_short_id(),
            name: derived_name.clone(),
            url: clean_url,
            name_prefix: String::new(),
            tag: derived_name.clone(),
            last_updated_at: now_millis(),
            node_count: 0,
            userinfo: userinfo_opt.unwrap_or_default(),
        };

        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            engine::apply_external_subscription(&mut guard.workspace, &sub, &raw_body)?;

            let mut bound_tpl_id = guard
                .workspace
                .templates
                .first()
                .map(|t| t.id.clone())
                .unwrap_or_default();

            if also_create_template {
                if let Ok((mut tpl, _)) = engine::parse_yaml_as_template(&derived_name, &raw_body) {
                    if !tpl.proxy_groups.is_empty() || !tpl.rules.is_empty() {
                        tpl.name = format!("{derived_name} · 模板");
                        bound_tpl_id = tpl.id.clone();
                        guard.workspace.templates.push(tpl);
                    }
                }
            }

            if also_create_output {
                let now = now_millis();
                let out = OutputSubscription {
                    id: new_short_id(),
                    name: derived_name.clone(),
                    alias: String::new(),
                    template_id: bound_tpl_id,
                    node_selection_mode: NodeSelectionMode::Tags,
                    selected_tags: vec![derived_name],
                    selected_node_ids: Vec::new(),
                    group_mode: GroupOrchestrationMode::Auto,
                    custom_groups: Vec::new(),
                    override_base_yaml: String::new(),
                    extra_rules: Vec::new(),
                    created_at: now,
                    updated_at: now,
                };
                let out_id = out.id.clone();
                guard.workspace.outputs.push(out);
                let mut settings = guard.settings.clone();
                settings.active_output_id = out_id;
                guard.save_settings(&settings)?;
            }

            guard.save_workspace()?;
        }

        self.build_snapshot()
    }

    pub async fn cmd_create_output(
        &self,
        mut output: OutputSubscription,
    ) -> Result<WorkspaceSnapshot, String> {
        let now = now_millis();
        if output.id.trim().is_empty() {
            output.id = new_short_id();
        }
        if output.name.trim().is_empty() {
            output.name = "新建订阅".to_string();
        } else {
            output.name = output.name.trim().to_string();
        }
        output.alias = output
            .alias
            .trim()
            .trim_end_matches(".yaml")
            .trim_end_matches(".yml")
            .to_string();
        output.created_at = now;
        output.updated_at = now;

        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            if output.template_id.trim().is_empty() {
                output.template_id = guard
                    .workspace
                    .templates
                    .first()
                    .map(|t| t.id.clone())
                    .unwrap_or_default();
            }
            let new_id = output.id.clone();
            guard.workspace.outputs.push(output);
            guard.save_workspace()?;
            let mut settings = guard.settings.clone();
            settings.active_output_id = new_id;
            guard.save_settings(&settings)?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_update_output(
        &self,
        mut output: OutputSubscription,
    ) -> Result<WorkspaceSnapshot, String> {
        if output.name.trim().is_empty() {
            return Err("订阅名称不能为空".to_string());
        }
        output.name = output.name.trim().to_string();
        output.alias = output
            .alias
            .trim()
            .trim_end_matches(".yaml")
            .trim_end_matches(".yml")
            .to_string();
        output.updated_at = now_millis();
        output.custom_groups = engine::normalize_proxy_groups(&output.custom_groups);

        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            if let Some(slot) = guard
                .workspace
                .outputs
                .iter_mut()
                .find(|o| o.id == output.id)
            {
                *slot = output;
            } else {
                guard.workspace.outputs.push(output);
            }
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_delete_output(
        &self,
        output_id: String,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            if guard.workspace.outputs.len() <= 1 {
                return Err("至少保留一个输出订阅".to_string());
            }
            guard.workspace.outputs.retain(|o| o.id != output_id);
            guard.save_workspace()?;
            if guard.settings.active_output_id == output_id {
                let mut settings = guard.settings.clone();
                settings.active_output_id = guard
                    .workspace
                    .outputs
                    .first()
                    .map(|o| o.id.clone())
                    .unwrap_or_default();
                guard.save_settings(&settings)?;
            }
        }
        self.build_snapshot()
    }

    pub async fn cmd_reorder_outputs(
        &self,
        ordered_ids: Vec<String>,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            let rank: HashMap<&str, usize> = ordered_ids
                .iter()
                .enumerate()
                .map(|(i, id)| (id.as_str(), i))
                .collect();
            let mut indexed: Vec<(usize, usize, OutputSubscription)> = guard
                .workspace
                .outputs
                .drain(..)
                .enumerate()
                .map(|(orig, o)| {
                    let r = rank.get(o.id.as_str()).copied().unwrap_or(usize::MAX);
                    (r, orig, o)
                })
                .collect();
            indexed.sort_by_key(|(r, orig, _)| (*r, *orig));
            guard.workspace.outputs = indexed.into_iter().map(|(_, _, o)| o).collect();
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_compile_output_preview(&self, output_id: String) -> Result<String, String> {
        let guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
        let output = guard
            .workspace
            .outputs
            .iter()
            .find(|o| o.id == output_id)
            .ok_or_else(|| "订阅不存在".to_string())?;
        Ok(engine::compile_output_subscription_with_templates(
            output,
            &guard.workspace.templates,
            &guard.workspace.nodes,
        ))
    }

    pub async fn cmd_preview_compiled_output(
        &self,
        output: OutputSubscription,
    ) -> Result<String, String> {
        let guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
        Ok(engine::compile_output_subscription_with_templates(
            &output,
            &guard.workspace.templates,
            &guard.workspace.nodes,
        ))
    }
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn resolve_domain_ips(domain: String) -> Result<Vec<String>, String> {
    network::resolve_domain_ips(&domain, network::DEFAULT_DOH_URL).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn convert_nodes_domain_to_ip(
    state: State<'_, Arc<AppRuntime>>,
    node_ids: Vec<String>,
    chosen_ip: Option<String>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_convert_nodes_domain_to_ip(node_ids, chosen_ip).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn restore_nodes_domain(
    state: State<'_, Arc<AppRuntime>>,
    node_ids: Vec<String>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_restore_nodes_domain(node_ids).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn parse_raw_node_yaml(
    state: State<'_, Arc<AppRuntime>>,
    raw_yaml: String,
) -> Result<Vec<ProxyNode>, String> {
    state.cmd_parse_raw_node_yaml(raw_yaml).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn export_nodes_uris(
    state: State<'_, Arc<AppRuntime>>,
    nodes: Vec<ProxyNode>,
) -> Result<Vec<String>, String> {
    state.cmd_export_nodes_uris(nodes).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn patch_node_raw_yaml(
    state: State<'_, Arc<AppRuntime>>,
    node: ProxyNode,
    name: String,
    server: String,
    port: u16,
    udp: bool,
    dialer_proxy: Option<String>,
) -> Result<ProxyNode, String> {
    state
        .cmd_patch_node_raw_yaml(node, name, server, port, udp, dialer_proxy)
        .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn upsert_external_subscription(
    state: State<'_, Arc<AppRuntime>>,
    sub: ExternalSubscription,
    fetch_now: Option<bool>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_upsert_external_subscription(sub, fetch_now).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn refresh_external_subscription(
    state: State<'_, Arc<AppRuntime>>,
    sub_id: String,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_refresh_external_subscription(sub_id).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn refresh_all_external_subscriptions(
    state: State<'_, Arc<AppRuntime>>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_refresh_all_external_subscriptions().await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn delete_external_subscription(
    state: State<'_, Arc<AppRuntime>>,
    sub_id: String,
    remove_nodes: bool,
) -> Result<WorkspaceSnapshot, String> {
    state
        .cmd_delete_external_subscription(sub_id, remove_nodes)
        .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn create_template_from_preset(
    state: State<'_, Arc<AppRuntime>>,
    preset_id: String,
    name: Option<String>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_create_template_from_preset(preset_id, name).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn import_template_yaml(
    state: State<'_, Arc<AppRuntime>>,
    name: String,
    raw_yaml: String,
    also_import_nodes: bool,
    node_tag: Option<String>,
) -> Result<WorkspaceSnapshot, String> {
    state
        .cmd_import_template_yaml(name, raw_yaml, also_import_nodes, node_tag)
        .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn save_template(
    state: State<'_, Arc<AppRuntime>>,
    template: ConfigTemplate,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_save_template(template).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn duplicate_template(
    state: State<'_, Arc<AppRuntime>>,
    template_id: String,
    new_name: Option<String>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_duplicate_template(template_id, new_name).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn delete_template(
    state: State<'_, Arc<AppRuntime>>,
    template_id: String,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_delete_template(template_id).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn import_full_clash_url(
    state: State<'_, Arc<AppRuntime>>,
    url: String,
    name: Option<String>,
    also_create_template: bool,
    also_create_output: bool,
) -> Result<WorkspaceSnapshot, String> {
    state
        .cmd_import_full_clash_url(url, name, also_create_template, also_create_output)
        .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn create_output(
    state: State<'_, Arc<AppRuntime>>,
    output: OutputSubscription,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_create_output(output).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn update_output(
    state: State<'_, Arc<AppRuntime>>,
    output: OutputSubscription,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_update_output(output).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn delete_output(
    state: State<'_, Arc<AppRuntime>>,
    output_id: String,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_delete_output(output_id).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn reorder_outputs(
    state: State<'_, Arc<AppRuntime>>,
    ordered_ids: Vec<String>,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_reorder_outputs(ordered_ids).await
}

#[cfg(feature = "desktop")]
#[cfg(feature = "desktop")]
#[tauri::command]
async fn compile_output_preview(
    state: State<'_, Arc<AppRuntime>>,
    output_id: String,
) -> Result<String, String> {
    state.cmd_compile_output_preview(output_id).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn preview_compiled_output(
    state: State<'_, Arc<AppRuntime>>,
    output: OutputSubscription,
) -> Result<String, String> {
    state.cmd_preview_compiled_output(output).await
}

impl AppRuntime {
    pub async fn cmd_reset_output_board_from_template(
        &self,
        output_id: String,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            let output = guard
                .workspace
                .outputs
                .iter()
                .find(|o| o.id == output_id)
                .cloned()
                .ok_or_else(|| "订阅不存在".to_string())?;
            let tpl = guard.find_template(&output.template_id).cloned();
            let eligible = engine::resolve_output_nodes(&output, &guard.workspace.nodes);
            let expanded = if let Some(ref t) = tpl {
                engine::expand_template_groups(&t.proxy_groups, &eligible)
            } else {
                engine::resolve_output_groups(&output, None, &eligible)
            };
            if let Some(slot) = guard
                .workspace
                .outputs
                .iter_mut()
                .find(|o| o.id == output_id)
            {
                slot.group_mode = GroupOrchestrationMode::Board;
                slot.custom_groups = expanded;
                slot.updated_at = now_millis();
            }
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_auto_group_output_by_region(
        &self,
        output_id: String,
    ) -> Result<WorkspaceSnapshot, String> {
        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            let output = guard
                .workspace
                .outputs
                .iter()
                .find(|o| o.id == output_id)
                .cloned()
                .ok_or_else(|| "订阅不存在".to_string())?;
            let eligible = engine::resolve_output_nodes(&output, &guard.workspace.nodes);
            let region_groups = engine::auto_group_nodes_by_region(&eligible);
            let region_names: Vec<String> = region_groups.iter().map(|g| g.name.clone()).collect();

            let mut base_groups = if output.group_mode == GroupOrchestrationMode::Board
                && !output.custom_groups.is_empty()
            {
                output.custom_groups.clone()
            } else {
                let tpl = guard.find_template(&output.template_id).cloned();
                engine::resolve_output_groups(&output, tpl.as_ref(), &eligible)
            };

            for rg in region_groups {
                if let Some(existing) = base_groups.iter_mut().find(|g| g.name == rg.name) {
                    existing.proxies = rg.proxies;
                } else {
                    base_groups.push(rg);
                }
            }
            if let Some(first) = base_groups.first_mut() {
                for rname in &region_names {
                    if !first.proxies.contains(rname) && first.name != *rname {
                        first.proxies.insert(0, rname.clone());
                    }
                }
            }

            if let Some(slot) = guard
                .workspace
                .outputs
                .iter_mut()
                .find(|o| o.id == output_id)
            {
                slot.group_mode = GroupOrchestrationMode::Board;
                slot.custom_groups = engine::normalize_proxy_groups(&base_groups);
                slot.updated_at = now_millis();
            }
            guard.save_workspace()?;
        }
        self.build_snapshot()
    }

    pub async fn cmd_test_nodes_latency(
        &self,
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

    pub async fn cmd_run_nodes_speedtest(
        self: &Arc<Self>,
        mut req: speedtest::SpeedtestRequest,
    ) -> Result<HashMap<String, speedtest::SpeedtestNodeResult>, String> {
        let data_root = {
            let guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            let root = guard.storage.data_root().to_path_buf();
            if req.context_proxies.is_empty() && req.context_groups.is_empty() {
                req.context_proxies = guard.workspace.nodes.clone();
                if let Some(active_out) = guard.resolve_active_output() {
                    let tpl = guard.find_template(&active_out.template_id);
                    let eligible = engine::resolve_output_nodes(active_out, &guard.workspace.nodes);
                    req.context_groups = engine::resolve_output_groups(active_out, tpl, &eligible);
                }
            }
            root
        };

        let rt_clone = self.clone();
        self.speedtest
            .run(&data_root, req, move |ev| {
                if let Ok(payload) = serde_json::to_value(&ev) {
                    rt_clone.emit_event("speedtest-progress", payload);
                }
            })
            .await
    }

    pub async fn cmd_cancel_nodes_speedtest(&self) -> Result<(), String> {
        self.speedtest.cancel();
        Ok(())
    }

    pub async fn cmd_toggle_sub_server(
        self: &Arc<Self>,
        running: bool,
        port: Option<u16>,
    ) -> Result<WorkspaceSnapshot, String> {
        if self.web_mode_port.is_some() {
            return self.build_snapshot();
        }
        let mut settings = self.settings_snapshot();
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
            let bound = self
                .sub_server
                .start_or_restart(settings.sub_port, self.clone())
                .await?;
            settings.sub_port = bound;
            settings.sub_running = true;
        } else {
            self.sub_server.stop().await;
            settings.sub_running = false;
        }

        {
            let mut guard = self.store.lock().map_err(|_| "存储锁异常".to_string())?;
            guard.save_settings(&settings)?;
        }

        self.build_snapshot()
    }

    pub async fn cmd_open_clash_import(&self, sub_url: String) -> Result<(), String> {
        if self.web_mode_port.is_some() {
            let _ = build_clash_import_scheme_url(&sub_url)?;
            return Ok(());
        }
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

    pub async fn cmd_open_data_dir(&self) -> Result<(), String> {
        if self.web_mode_port.is_some() {
            return Err("Web 服务端模式请在宿主机挂载目录查看配置".to_string());
        }
        let dir = self.data_dir_path();
        open_directory_in_os(&dir)
    }

    pub async fn cmd_sync_get_overview(&self) -> Result<SyncOverview, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(&data_root, "getOverview", serde_json::json!({}), 20)
            .await
    }

    pub async fn cmd_sync_set_relay_mode(
        &self,
        mode: String,
        custom_uri: Option<String>,
    ) -> Result<SyncRelayStatus, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "setRelayMode",
                serde_json::json!({
                    "mode": mode,
                    "customUri": custom_uri.unwrap_or_default(),
                }),
                20,
            )
            .await
    }

    pub async fn cmd_sync_unlock_official_relay(
        &self,
        code: String,
    ) -> Result<SyncRelayStatus, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "unlockOfficialRelay",
                serde_json::json!({ "code": code }),
                20,
            )
            .await
    }

    pub async fn cmd_sync_set_device_label(&self, label: String) -> Result<String, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "setDeviceLabel",
                serde_json::json!({ "label": label }),
                15,
            )
            .await
    }

    pub async fn cmd_sync_ping_relay(
        &self,
        draft_uri: Option<String>,
    ) -> Result<SyncPingInfo, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "pingRelay",
                serde_json::json!({ "draftUri": draft_uri.unwrap_or_default() }),
                20,
            )
            .await
    }

    pub async fn cmd_sync_list_inbox(&self) -> Result<Vec<SyncInboxItem>, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(&data_root, "listInbox", serde_json::json!({}), 25)
            .await
    }

    pub async fn cmd_sync_start_watch_inbox(&self) -> Result<bool, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(&data_root, "startWatchInbox", serde_json::json!({}), 15)
            .await
    }

    pub async fn cmd_sync_stop_watch_inbox(&self) -> Result<bool, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(&data_root, "stopWatchInbox", serde_json::json!({}), 10)
            .await
    }

    pub async fn cmd_sync_apply_inbox_item(
        &self,
        item_id: String,
        import_mode: String,
    ) -> Result<SyncApplyResponse, String> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct BundleWrap {
            bundle_json: String,
        }
        let data_root = self.data_dir_path();
        let wrap: BundleWrap = self
            .sync
            .call_rpc(
                &data_root,
                "fetchInboxBundle",
                serde_json::json!({ "itemId": item_id }),
                95,
            )
            .await?;
        let summary = self.import_sync_bundle(&wrap.bundle_json, &import_mode)?;
        let snapshot = self.build_snapshot()?;
        Ok(SyncApplyResponse { summary, snapshot })
    }

    pub async fn cmd_sync_dismiss_inbox_item(&self, item_id: String) -> Result<bool, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "dismissInboxItem",
                serde_json::json!({ "itemId": item_id }),
                35,
            )
            .await
    }

    pub async fn cmd_sync_revoke_device(&self, device_id: String) -> Result<bool, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "revokeDevice",
                serde_json::json!({ "deviceId": device_id }),
                20,
            )
            .await
    }

    pub async fn cmd_sync_send_to_device(
        &self,
        device_id: String,
        delivery_mode: String,
        scope: Option<String>,
    ) -> Result<SyncDirectSendResult, String> {
        let (bundle_json, summary) = self.export_sync_bundle(scope.as_deref().unwrap_or("all"))?;
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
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

    pub async fn cmd_sync_start_pair(
        &self,
        mode: i32,
        include_relay: bool,
    ) -> Result<SyncFlowSession, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "startPair",
                serde_json::json!({
                    "mode": mode,
                    "includeRelay": include_relay,
                }),
                25,
            )
            .await
    }

    pub async fn cmd_sync_accept_pair(
        &self,
        code_or_uri: String,
    ) -> Result<SyncFlowSession, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "acceptPair",
                serde_json::json!({ "codeOrUri": code_or_uri }),
                25,
            )
            .await
    }

    pub async fn cmd_sync_start_oneshot_send(
        &self,
        mode: i32,
        include_relay: bool,
        scope: Option<String>,
    ) -> Result<SyncFlowSession, String> {
        let (bundle_json, summary) = self.export_sync_bundle(scope.as_deref().unwrap_or("all"))?;
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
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

    pub async fn cmd_sync_start_receive(
        &self,
        code_or_uri: String,
    ) -> Result<SyncFlowSession, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "startReceive",
                serde_json::json!({ "codeOrUri": code_or_uri }),
                25,
            )
            .await
    }

    pub async fn cmd_sync_apply_preview(
        &self,
        preview_id: String,
        import_mode: String,
    ) -> Result<SyncApplyResponse, String> {
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct BundleWrap {
            bundle_json: String,
        }
        let data_root = self.data_dir_path();
        let wrap: BundleWrap = self
            .sync
            .call_rpc(
                &data_root,
                "takePreviewBundle",
                serde_json::json!({ "previewId": preview_id }),
                15,
            )
            .await?;
        let summary = self.import_sync_bundle(&wrap.bundle_json, &import_mode)?;
        let snapshot = self.build_snapshot()?;
        Ok(SyncApplyResponse { summary, snapshot })
    }

    pub async fn cmd_sync_discard_preview(&self, preview_id: String) -> Result<bool, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "discardPreview",
                serde_json::json!({ "previewId": preview_id }),
                10,
            )
            .await
    }

    pub async fn cmd_sync_get_flow_status(
        &self,
        session_id: String,
    ) -> Result<SyncFlowStatus, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "getFlowStatus",
                serde_json::json!({ "sessionId": session_id }),
                10,
            )
            .await
    }

    pub async fn cmd_sync_submit_sas(
        &self,
        session_id: String,
        sas_code: String,
    ) -> Result<bool, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "submitSas",
                serde_json::json!({
                    "sessionId": session_id,
                    "sasCode": sas_code,
                }),
                10,
            )
            .await
    }

    pub async fn cmd_sync_confirm_sas(
        &self,
        session_id: String,
        approved: bool,
    ) -> Result<bool, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "confirmSas",
                serde_json::json!({
                    "sessionId": session_id,
                    "approved": approved,
                }),
                10,
            )
            .await
    }

    pub async fn cmd_sync_cancel_flow(&self, session_id: String) -> Result<bool, String> {
        let data_root = self.data_dir_path();
        self.sync
            .call_rpc(
                &data_root,
                "cancelFlow",
                serde_json::json!({ "sessionId": session_id }),
                10,
            )
            .await
    }
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn reset_output_board_from_template(
    state: State<'_, Arc<AppRuntime>>,
    output_id: String,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_reset_output_board_from_template(output_id).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn auto_group_output_by_region(
    state: State<'_, Arc<AppRuntime>>,
    output_id: String,
) -> Result<WorkspaceSnapshot, String> {
    state.cmd_auto_group_output_by_region(output_id).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn test_nodes_latency(
    state: State<'_, Arc<AppRuntime>>,
    nodes: Vec<ProxyNode>,
) -> Result<HashMap<String, Option<u64>>, String> {
    state.cmd_test_nodes_latency(nodes).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn run_nodes_speedtest(
    state: State<'_, Arc<AppRuntime>>,
    req: speedtest::SpeedtestRequest,
) -> Result<HashMap<String, speedtest::SpeedtestNodeResult>, String> {
    state.inner().cmd_run_nodes_speedtest(req).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn cancel_nodes_speedtest(state: State<'_, Arc<AppRuntime>>) -> Result<(), String> {
    state.cmd_cancel_nodes_speedtest().await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn toggle_sub_server(
    state: State<'_, Arc<AppRuntime>>,
    running: bool,
    port: Option<u16>,
) -> Result<WorkspaceSnapshot, String> {
    state.inner().cmd_toggle_sub_server(running, port).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn open_clash_import(
    state: State<'_, Arc<AppRuntime>>,
    sub_url: String,
) -> Result<(), String> {
    state.cmd_open_clash_import(sub_url).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn open_data_dir(state: State<'_, Arc<AppRuntime>>) -> Result<(), String> {
    state.cmd_open_data_dir().await
}

// ============================================================================
// Cross-Device Sync (synctool) IPC Commands
// ============================================================================

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_get_overview(state: State<'_, Arc<AppRuntime>>) -> Result<SyncOverview, String> {
    state.cmd_sync_get_overview().await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_set_relay_mode(
    state: State<'_, Arc<AppRuntime>>,
    mode: String,
    custom_uri: Option<String>,
) -> Result<SyncRelayStatus, String> {
    state.cmd_sync_set_relay_mode(mode, custom_uri).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_unlock_official_relay(
    state: State<'_, Arc<AppRuntime>>,
    code: String,
) -> Result<SyncRelayStatus, String> {
    state.cmd_sync_unlock_official_relay(code).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_set_device_label(
    state: State<'_, Arc<AppRuntime>>,
    label: String,
) -> Result<String, String> {
    state.cmd_sync_set_device_label(label).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_ping_relay(
    state: State<'_, Arc<AppRuntime>>,
    draft_uri: Option<String>,
) -> Result<SyncPingInfo, String> {
    state.cmd_sync_ping_relay(draft_uri).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_list_inbox(state: State<'_, Arc<AppRuntime>>) -> Result<Vec<SyncInboxItem>, String> {
    state.cmd_sync_list_inbox().await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_start_watch_inbox(state: State<'_, Arc<AppRuntime>>) -> Result<bool, String> {
    state.cmd_sync_start_watch_inbox().await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_stop_watch_inbox(state: State<'_, Arc<AppRuntime>>) -> Result<bool, String> {
    state.cmd_sync_stop_watch_inbox().await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_apply_inbox_item(
    state: State<'_, Arc<AppRuntime>>,
    item_id: String,
    import_mode: String,
) -> Result<SyncApplyResponse, String> {
    state.cmd_sync_apply_inbox_item(item_id, import_mode).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_dismiss_inbox_item(
    state: State<'_, Arc<AppRuntime>>,
    item_id: String,
) -> Result<bool, String> {
    state.cmd_sync_dismiss_inbox_item(item_id).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_revoke_device(
    state: State<'_, Arc<AppRuntime>>,
    device_id: String,
) -> Result<bool, String> {
    state.cmd_sync_revoke_device(device_id).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_send_to_device(
    state: State<'_, Arc<AppRuntime>>,
    device_id: String,
    delivery_mode: String,
    scope: Option<String>,
) -> Result<SyncDirectSendResult, String> {
    state
        .cmd_sync_send_to_device(device_id, delivery_mode, scope)
        .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_start_pair(
    state: State<'_, Arc<AppRuntime>>,
    mode: i32,
    include_relay: bool,
) -> Result<SyncFlowSession, String> {
    state.cmd_sync_start_pair(mode, include_relay).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_accept_pair(
    state: State<'_, Arc<AppRuntime>>,
    code_or_uri: String,
) -> Result<SyncFlowSession, String> {
    state.cmd_sync_accept_pair(code_or_uri).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_start_oneshot_send(
    state: State<'_, Arc<AppRuntime>>,
    mode: i32,
    include_relay: bool,
    scope: Option<String>,
) -> Result<SyncFlowSession, String> {
    state
        .cmd_sync_start_oneshot_send(mode, include_relay, scope)
        .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_start_receive(
    state: State<'_, Arc<AppRuntime>>,
    code_or_uri: String,
) -> Result<SyncFlowSession, String> {
    state.cmd_sync_start_receive(code_or_uri).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_apply_preview(
    state: State<'_, Arc<AppRuntime>>,
    preview_id: String,
    import_mode: String,
) -> Result<SyncApplyResponse, String> {
    state.cmd_sync_apply_preview(preview_id, import_mode).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_discard_preview(
    state: State<'_, Arc<AppRuntime>>,
    preview_id: String,
) -> Result<bool, String> {
    state.cmd_sync_discard_preview(preview_id).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_get_flow_status(
    state: State<'_, Arc<AppRuntime>>,
    session_id: String,
) -> Result<SyncFlowStatus, String> {
    state.cmd_sync_get_flow_status(session_id).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_submit_sas(
    state: State<'_, Arc<AppRuntime>>,
    session_id: String,
    sas_code: String,
) -> Result<bool, String> {
    state.cmd_sync_submit_sas(session_id, sas_code).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_confirm_sas(
    state: State<'_, Arc<AppRuntime>>,
    session_id: String,
    approved: bool,
) -> Result<bool, String> {
    state.cmd_sync_confirm_sas(session_id, approved).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn sync_cancel_flow(
    state: State<'_, Arc<AppRuntime>>,
    session_id: String,
) -> Result<bool, String> {
    state.cmd_sync_cancel_flow(session_id).await
}

// ============================================================================
// Application Bootstrap
// ============================================================================

#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
fn show_and_focus_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg(feature = "desktop")]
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
        .setup(move |app| {
            let rt_bg = runtime_setup;
            let app_handle = app.handle().clone();
            let mut rx = rt_bg.subscribe_events();
            tauri::async_runtime::spawn(async move {
                use tauri::Emitter as _;
                loop {
                    match rx.recv().await {
                        Ok(ev) => {
                            let _ = app_handle.emit(&ev.event, ev.payload);
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
            });

            let rt_init = rt_bg.clone();
            tauri::async_runtime::spawn(async move {
                let data_root = rt_init.data_dir_path();
                let _ = tokio::task::spawn_blocking(move || {
                    speedtest::cleanup_stale_helpers(&data_root);
                })
                .await;

                let settings = rt_init.settings_snapshot();
                if settings.sub_running {
                    if let Ok(bound_port) = rt_init
                        .sub_server
                        .start_or_restart(settings.sub_port, rt_init.clone())
                        .await
                    {
                        if bound_port != settings.sub_port {
                            let _ = rt_init.update_bound_sub_port(bound_port);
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
            select_output,
            import_nodes_raw,
            update_global_node,
            rename_global_node,
            delete_global_nodes,
            reorder_global_nodes,
            reorder_nodes_by_tags,
            batch_tag_nodes,
            batch_rename_nodes,
            batch_bind_relay,
            convert_nodes_domain_to_ip,
            restore_nodes_domain,
            resolve_domain_ips,
            parse_raw_node_yaml,
            export_nodes_uris,
            patch_node_raw_yaml,
            upsert_external_subscription,
            refresh_external_subscription,
            refresh_all_external_subscriptions,
            delete_external_subscription,
            create_template_from_preset,
            import_template_yaml,
            save_template,
            duplicate_template,
            delete_template,
            import_full_clash_url,
            create_output,
            update_output,
            delete_output,
            reorder_outputs,
            compile_output_preview,
            preview_compiled_output,
            reset_output_board_from_template,
            auto_group_output_by_region,
            test_nodes_latency,
            run_nodes_speedtest,
            cancel_nodes_speedtest,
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
    use uuid::Uuid;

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
    async fn test_v2_domain_conversion_restore_and_sync_roundtrip() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "configbox_v2_rt_{}",
            Uuid::new_v4().simple()
        ));
        let mgr = StorageManager::with_root(tmp_dir.clone(), true);
        let rt = AppRuntime::with_storage(mgr);

        let snap0 = rt.build_snapshot().unwrap();
        assert_eq!(snap0.outputs.len(), 1);
        assert!(snap0.templates.len() >= 2);

        let raw_nodes = r#"proxies:
  - name: "Dead-First"
    type: trojan
    server: dead.invalid
    port: 443
    password: p1
  - name: "VLESS-WS-Slow"
    type: vless
    server: ws.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    tls: true
    network: ws
    ws-opts:
      path: /ws
"#;
        let (parsed, _) = engine::parse_subscription_nodes(raw_nodes, None, "").unwrap();
        {
            let mut guard = rt.store.lock().unwrap();
            engine::add_nodes_to_workspace(
                &mut guard.workspace,
                parsed,
                &["机场A".to_string()],
            );
            guard.save_workspace().unwrap();
        }

        let snap1 = rt.build_snapshot().unwrap();
        assert_eq!(snap1.nodes.len(), 2);
        assert!(snap1.compiled_yaml.contains("VLESS-WS-Slow"));

        let converted = convert_nodes_domains_with_resolver(
            &snap1.nodes,
            &[],
            None,
            |dom| async move {
                match dom.as_str() {
                    "dead.invalid" => Err("NXDOMAIN".to_string()),
                    "ws.example.com" => Ok(vec!["203.0.113.10".to_string()]),
                    _ => Err("unexpected".to_string()),
                }
            },
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(converted[0].server, "dead.invalid");
        assert_eq!(converted[1].server, "203.0.113.10");
        assert_eq!(
            converted[1].original_domain.as_deref(),
            Some("ws.example.com")
        );

        let restored = restore_nodes_domain_in_slice(&converted, &[])
            .unwrap()
            .unwrap();
        assert_eq!(restored[1].server, "ws.example.com");
        assert!(restored[1].original_domain.is_none());

        // Export v2 bundle and import into a second runtime (merge + overwrite)
        let (bundle_json, summary) = rt.export_sync_bundle("all").unwrap();
        assert_eq!(summary.bundle_schema_version, 2);
        assert_eq!(summary.node_count, 2);
        assert_eq!(summary.output_count, 1);

        let tmp_dir2 = std::env::temp_dir().join(format!(
            "configbox_v2_sync_{}",
            Uuid::new_v4().simple()
        ));
        let rt2 = AppRuntime::with_storage(StorageManager::with_root(tmp_dir2.clone(), true));
        let merge_sum = rt2.import_sync_bundle(&bundle_json, "merge").unwrap();
        assert_eq!(merge_sum.nodes_added, 2);

        let overwrite_sum = rt2.import_sync_bundle(&bundle_json, "overwrite").unwrap();
        assert_eq!(overwrite_sum.nodes_updated, 2);
        let snap_rt2 = rt2.build_snapshot().unwrap();
        assert_eq!(snap_rt2.nodes.len(), 2);

        let _ = std::fs::remove_dir_all(&tmp_dir);
        let _ = std::fs::remove_dir_all(&tmp_dir2);
    }
}
