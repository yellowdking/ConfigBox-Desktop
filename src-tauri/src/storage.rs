use crate::engine;
use crate::models::{
    DesktopSettings, NodeSource, NodeSubscription, ProfileMeta, ProxyGroupEntry, ProxyNode,
    RuleEntry, SplitProfile, WorkspaceData,
};
use crate::yaml_codec::{self, YamlMap};
use indexmap::IndexMap;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

pub const CONFIG_DIR_NAME: &str = "BoxConfig";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NodeOriginRef {
    profile_id: String,
    profile_name: String,
}

pub struct StorageManager {
    data_root: PathBuf,
    profiles_root: PathBuf,
    portable: bool,
}

fn safe_id_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-zA-Z0-9_-]+$").expect("valid safe id regex"))
}

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn strip_windows_verbatim(path: PathBuf) -> PathBuf {
    if let Some(s) = path.to_str() {
        if let Some(unc_rest) = s
            .strip_prefix(r"\\?\UNC\")
            .or_else(|| s.strip_prefix(r"\\?\unc\"))
        {
            return PathBuf::from(format!(r"\\{unc_rest}"));
        }
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path
}

/// Resolves the directory containing the standalone executable (or the folder containing
/// `<App>.app` when running from `.app/Contents/MacOS/<bin>` on macOS).
pub fn resolve_exe_host_dir(exe_path: &Path) -> Option<PathBuf> {
    let exe_dir = exe_path.parent()?;
    if exe_dir.file_name().and_then(|n| n.to_str()) == Some("MacOS") {
        if let Some(contents_dir) = exe_dir.parent() {
            if contents_dir.file_name().and_then(|n| n.to_str()) == Some("Contents") {
                if let Some(app_dir) = contents_dir.parent() {
                    let is_app_bundle = app_dir
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(|s| s.ends_with(".app"))
                        .unwrap_or(false);
                    if is_app_bundle {
                        if let Some(host_dir) = app_dir.parent() {
                            let resolved = if host_dir.as_os_str().is_empty() {
                                PathBuf::from(".")
                            } else {
                                host_dir.to_path_buf()
                            };
                            return Some(strip_windows_verbatim(resolved));
                        }
                    }
                }
            }
        }
    }

    let resolved = if exe_dir.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        exe_dir.to_path_buf()
    };
    Some(strip_windows_verbatim(resolved))
}

pub fn probe_writable_dir(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe_name = format!(
        ".write_probe_{}_{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    );
    let probe_path = dir.join(probe_name);
    match fs::write(&probe_path, b"boxconfig") {
        Ok(()) => {
            let _ = fs::remove_file(&probe_path);
            true
        }
        Err(_) => false,
    }
}

pub fn detect_data_root() -> (PathBuf, bool) {
    if let Some(env_dir) = std::env::var_os("CONFIGBOX_DATA_DIR").filter(|v| !v.is_empty()) {
        let dir = PathBuf::from(env_dir);
        let _ = fs::create_dir_all(&dir);
        let clean = fs::canonicalize(&dir)
            .map(strip_windows_verbatim)
            .unwrap_or_else(|_| strip_windows_verbatim(dir));
        return (clean, true);
    }

    let exe_candidate = std::env::var_os("APPIMAGE")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::current_exe().ok());

    if let Some(exe_path) = exe_candidate {
        if let Some(host_dir) = resolve_exe_host_dir(&exe_path) {
            let box_config_dir = host_dir.join(CONFIG_DIR_NAME);
            if probe_writable_dir(&box_config_dir) {
                let clean = fs::canonicalize(&box_config_dir)
                    .map(strip_windows_verbatim)
                    .unwrap_or_else(|_| strip_windows_verbatim(box_config_dir));
                return (clean, true);
            }
        }
    }

    let fallback = dirs::data_dir()
        .map(|d| strip_windows_verbatim(d.join(CONFIG_DIR_NAME)))
        .unwrap_or_else(|| PathBuf::from(".").join(CONFIG_DIR_NAME));
    let _ = fs::create_dir_all(&fallback);
    let clean_fallback = fs::canonicalize(&fallback)
        .map(strip_windows_verbatim)
        .unwrap_or(fallback);
    (clean_fallback, false)
}

pub fn write_text_atomic(target: &Path, content: &str) -> Result<(), String> {
    write_bytes_atomic(target, content.as_bytes())
}

pub fn write_bytes_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "无效的目标文件路径".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;

    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp_path = parent.join(format!(".{file_name}.tmp"));

    fs::write(&tmp_path, bytes).map_err(|e| format!("写入临时文件失败: {e}"))?;
    if fs::rename(&tmp_path, target).is_err() {
        fs::write(target, bytes).map_err(|e| format!("写入目标文件失败: {e}"))?;
        let _ = fs::remove_file(&tmp_path);
    }
    Ok(())
}

impl Default for StorageManager {
    fn default() -> Self {
        Self::new()
    }
}

impl StorageManager {
    pub fn new() -> Self {
        let (data_root, portable) = detect_data_root();
        Self::with_root(data_root, portable)
    }

    pub fn with_root(data_root: PathBuf, portable: bool) -> Self {
        let data_root = strip_windows_verbatim(data_root);
        let profiles_root = data_root.join("profiles");
        let runtime_dir = data_root.join("runtime");
        let _ = fs::create_dir_all(&profiles_root);
        let _ = fs::create_dir_all(&runtime_dir);
        Self {
            data_root,
            profiles_root,
            portable,
        }
    }

    pub fn is_portable(&self) -> bool {
        self.portable
    }

    pub fn data_root(&self) -> &Path {
        &self.data_root
    }

    pub fn data_dir_string(&self) -> String {
        self.data_root.to_string_lossy().to_string()
    }

    pub fn runtime_yaml_path(&self) -> PathBuf {
        self.data_root.join("runtime").join("active.yaml")
    }

    pub fn v2_workspace_path(&self) -> PathBuf {
        self.data_root.join("v2").join("workspace.json")
    }

    pub fn save_workspace(&self, data: &WorkspaceData) -> Result<(), String> {
        let mut normalized = data.clone();
        normalized.schema_version = 2;
        let json_str = serde_json::to_string_pretty(&normalized)
            .map_err(|e| format!("序列化工作区失败: {e}"))?;
        write_text_atomic(&self.v2_workspace_path(), &json_str)
    }

    pub fn load_or_migrate_v2(&self) -> (WorkspaceData, DesktopSettings) {
        let mut settings = self.load_settings();
        let ws_path = self.v2_workspace_path();
        if let Ok(raw) = fs::read_to_string(&ws_path) {
            if let Ok(mut parsed) = serde_json::from_str::<WorkspaceData>(&raw) {
                parsed.schema_version = 2;
                if parsed.templates.is_empty() {
                    parsed.templates = engine::default_starter_templates();
                }
                if parsed.outputs.is_empty() {
                    let defaults = engine::default_workspace_data();
                    parsed.outputs = defaults.outputs;
                }
                if settings.active_output_id.is_empty()
                    || !parsed.outputs.iter().any(|o| o.id == settings.active_output_id)
                {
                    settings.active_output_id = parsed
                        .outputs
                        .first()
                        .map(|o| o.id.clone())
                        .unwrap_or_default();
                    let _ = self.save_settings(&settings);
                }
                return (parsed, settings);
            }
        }

        let legacy_profiles = self.load_all_profiles();
        let (workspace, migrated_active_id) =
            engine::migrate_v1_profiles_to_v2(&legacy_profiles, &settings.active_profile_id);
        settings.active_output_id = migrated_active_id;
        let _ = self.save_workspace(&workspace);
        let _ = self.save_settings(&settings);
        (workspace, settings)
    }

    fn settings_path(&self) -> PathBuf {
        self.data_root.join("settings.json")
    }

    pub fn load_settings(&self) -> DesktopSettings {
        let path = self.settings_path();
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(mut parsed) = serde_json::from_str::<DesktopSettings>(&raw) {
                if parsed.sub_port == 0 {
                    parsed.sub_port = 17890;
                }
                return parsed;
            }
        }
        let defaults = DesktopSettings::default();
        let _ = self.save_settings(&defaults);
        defaults
    }

    pub fn save_settings(&self, settings: &DesktopSettings) -> Result<(), String> {
        let json_str = serde_json::to_string_pretty(settings)
            .map_err(|e| format!("序列化设置失败: {e}"))?;
        write_text_atomic(&self.settings_path(), &json_str)
    }

    fn resolve_profile_dir(&self, profile_id: &str) -> Result<PathBuf, String> {
        if !safe_id_regex().is_match(profile_id) {
            return Err(format!("非法的配置 ID: {profile_id}"));
        }
        Ok(self.profiles_root.join(profile_id))
    }

    pub fn list_profiles(&self) -> Vec<ProfileMeta> {
        let Ok(entries) = fs::read_dir(&self.profiles_root) else {
            return Vec::new();
        };

        let mut metas: Vec<ProfileMeta> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.path().is_dir())
            .filter_map(|e| {
                let dir_name = e.file_name().to_string_lossy().to_string();
                if !safe_id_regex().is_match(&dir_name) {
                    return None;
                }
                let meta_path = e.path().join("meta.json");
                let raw = fs::read_to_string(meta_path).ok()?;
                serde_json::from_str::<ProfileMeta>(&raw).ok()
            })
            .collect();

        metas.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        metas
    }

    pub fn load_all_profiles(&self) -> Vec<SplitProfile> {
        let metas = self.list_profiles();
        metas
            .into_iter()
            .filter_map(|m| self.load_profile(&m.id))
            .collect()
    }

    pub fn load_profile(&self, profile_id: &str) -> Option<SplitProfile> {
        let dir = self.resolve_profile_dir(profile_id).ok()?;
        let meta_file = dir.join("meta.json");
        if !meta_file.is_file() {
            return None;
        }

        let meta_raw = fs::read_to_string(&meta_file).ok()?;
        let mut meta: ProfileMeta = serde_json::from_str(&meta_raw).ok()?;

        let base_yaml = fs::read_to_string(dir.join("base.yaml")).unwrap_or_default();

        let node_subscriptions: Vec<NodeSubscription> =
            fs::read_to_string(dir.join("node_subscriptions.json"))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();

        let valid_sub_ids: HashSet<String> =
            node_subscriptions.iter().map(|s| s.id.clone()).collect();

        let sub_map: HashMap<String, String> = fs::read_to_string(dir.join("node_sub_map.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        let origin_map: HashMap<String, NodeOriginRef> =
            fs::read_to_string(dir.join("node_origins.json"))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();

        let original_domains_map: HashMap<String, String> =
            fs::read_to_string(dir.join("node_original_domains.json"))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();

        let sub_proxies: Vec<ProxyNode> =
            read_proxy_list_file(&dir.join("proxies.yaml"), NodeSource::Subscription)
                .into_iter()
                .map(|mut node| {
                    node.subscription_id = sub_map
                        .get(&node.name)
                        .filter(|id| valid_sub_ids.contains(*id))
                        .cloned();
                    if let Some(orig) = origin_map.get(&node.name) {
                        node.origin_profile_id = Some(orig.profile_id.clone());
                        node.origin_profile_name = Some(orig.profile_name.clone());
                    }
                    if engine::is_ip_address(&node.server) {
                        if let Some(dom) = original_domains_map
                            .get(&node.name)
                            .map(|s| s.trim())
                            .filter(|d| !d.is_empty() && !engine::is_ip_address(d))
                        {
                            node.original_domain = Some(dom.to_string());
                        }
                    }
                    node
                })
                .collect();

        let custom_proxies: Vec<ProxyNode> =
            read_proxy_list_file(&dir.join("custom_proxies.yaml"), NodeSource::Custom)
                .into_iter()
                .map(|mut node| {
                    if let Some(orig) = origin_map.get(&node.name) {
                        node.origin_profile_id = Some(orig.profile_id.clone());
                        node.origin_profile_name = Some(orig.profile_name.clone());
                    }
                    if engine::is_ip_address(&node.server) {
                        if let Some(dom) = original_domains_map
                            .get(&node.name)
                            .map(|s| s.trim())
                            .filter(|d| !d.is_empty() && !engine::is_ip_address(d))
                        {
                            node.original_domain = Some(dom.to_string());
                        }
                    }
                    node
                })
                .collect();

        let mut all_proxies: Vec<ProxyNode> =
            sub_proxies.into_iter().chain(custom_proxies).collect();

        if let Some(saved_order) = fs::read_to_string(dir.join("node_order.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        {
            if !saved_order.is_empty() {
                let order_index: HashMap<String, usize> = saved_order
                    .into_iter()
                    .enumerate()
                    .map(|(idx, name)| (name, idx))
                    .collect();
                all_proxies
                    .sort_by_key(|n| order_index.get(&n.name).copied().unwrap_or(usize::MAX));
            }
        }

        let all_proxies = engine::deduplicate_nodes(&all_proxies);

        let disabled_groups: HashSet<String> = fs::read_to_string(dir.join("disabled_groups.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
            .unwrap_or_default()
            .into_iter()
            .collect();

        let raw_groups: Vec<ProxyGroupEntry> = read_group_list_file(&dir.join("groups.yaml"))
            .into_iter()
            .map(|mut g| {
                g.enabled = !disabled_groups.contains(&g.name);
                g
            })
            .collect();
        let groups = engine::normalize_proxy_groups(&raw_groups);

        let rules: Vec<RuleEntry> = fs::read_to_string(dir.join("rules.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        let rule_providers_yaml = fs::read_to_string(dir.join("rule_providers.yaml"))
            .or_else(|_| fs::read_to_string(dir.join("rule_providers.json")))
            .unwrap_or_default();

        meta.node_count = all_proxies.len();
        meta.group_count = groups.len();
        meta.rule_count = rules.len();
        meta.relay_bound_count = all_proxies
            .iter()
            .filter(|n| {
                n.dialer_proxy
                    .as_deref()
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false)
            })
            .count();
        meta.subscription_count = node_subscriptions.len();

        Some(SplitProfile {
            meta,
            base_config_yaml: base_yaml,
            proxies: all_proxies,
            proxy_groups: groups,
            rules,
            rule_providers_yaml,
            node_subscriptions,
        })
    }

    pub fn save_profile(&self, profile: &SplitProfile) -> Result<SplitProfile, String> {
        self.save_profile_diff(None, profile)
    }

    pub fn save_profile_diff(
        &self,
        prev: Option<&SplitProfile>,
        profile: &SplitProfile,
    ) -> Result<SplitProfile, String> {
        self.save_profile_diff_with_report(prev, profile)
            .map(|(saved, _)| saved)
    }

    pub fn save_profile_diff_with_report(
        &self,
        prev: Option<&SplitProfile>,
        profile: &SplitProfile,
    ) -> Result<(SplitProfile, Vec<&'static str>), String> {
        let mut updated = profile.clone();
        updated.proxies = engine::deduplicate_nodes(&updated.proxies);
        updated.proxy_groups = engine::normalize_proxy_groups(&updated.proxy_groups);
        updated.meta.updated_at = now_millis();
        if updated.meta.created_at <= 0 {
            updated.meta.created_at = updated.meta.updated_at;
        }
        updated.meta.node_count = updated.proxies.len();
        updated.meta.group_count = updated.proxy_groups.len();
        updated.meta.rule_count = updated.rules.len();
        updated.meta.relay_bound_count = updated
            .proxies
            .iter()
            .filter(|n| {
                n.dialer_proxy
                    .as_deref()
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false)
            })
            .count();
        updated.meta.subscription_count = updated.node_subscriptions.len();

        let dir = self.resolve_profile_dir(&updated.meta.id)?;
        let dir_initialized = dir.join("meta.json").is_file();
        fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败: {e}"))?;

        let baseline = prev.filter(|p| dir_initialized && p.meta.id == updated.meta.id);
        let mut written_files: Vec<&'static str> = Vec::new();

        let base_dirty = baseline.is_none_or(|p| {
            !dir.join("base.yaml").is_file() || p.base_config_yaml != updated.base_config_yaml
        });
        if base_dirty {
            write_text_atomic(&dir.join("base.yaml"), &updated.base_config_yaml)?;
            written_files.push("base.yaml");
        }

        let sub_proxies_dirty = baseline.is_none_or(|p| {
            !dir.join("proxies.yaml").is_file()
                || !dir.join("node_order.json").is_file()
                || !proxies_content_eq(&p.proxies, &updated.proxies, NodeSource::Subscription)
        });
        if sub_proxies_dirty {
            let sub_nodes: Vec<&ProxyNode> = updated
                .proxies
                .iter()
                .filter(|n| n.source == NodeSource::Subscription)
                .collect();
            write_proxy_list_file(&dir.join("proxies.yaml"), &sub_nodes)?;
            written_files.push("proxies.yaml");
        }

        let custom_proxies_dirty = baseline.is_none_or(|p| {
            !dir.join("custom_proxies.yaml").is_file()
                || !dir.join("node_order.json").is_file()
                || !proxies_content_eq(&p.proxies, &updated.proxies, NodeSource::Custom)
        });
        if custom_proxies_dirty {
            let custom_nodes: Vec<&ProxyNode> = updated
                .proxies
                .iter()
                .filter(|n| n.source == NodeSource::Custom)
                .collect();
            write_proxy_list_file(&dir.join("custom_proxies.yaml"), &custom_nodes)?;
            written_files.push("custom_proxies.yaml");
        }

        let order_dirty = baseline.is_none_or(|p| {
            !dir.join("node_order.json").is_file()
                || !p
                    .proxies
                    .iter()
                    .map(|n| n.name.as_str())
                    .eq(updated.proxies.iter().map(|n| n.name.as_str()))
        });
        if order_dirty {
            let order_names: Vec<&str> = updated.proxies.iter().map(|n| n.name.as_str()).collect();
            let order_json = serde_json::to_string_pretty(&order_names)
                .map_err(|e| format!("序列化 node_order.json 失败: {e}"))?;
            write_text_atomic(&dir.join("node_order.json"), &order_json)?;
            written_files.push("node_order.json");
        }

        let subs_dirty = baseline.is_none_or(|p| {
            !dir.join("node_subscriptions.json").is_file()
                || p.node_subscriptions != updated.node_subscriptions
        });
        if subs_dirty {
            let subs_json = serde_json::to_string_pretty(&updated.node_subscriptions)
                .map_err(|e| format!("序列化 node_subscriptions.json 失败: {e}"))?;
            write_text_atomic(&dir.join("node_subscriptions.json"), &subs_json)?;
            written_files.push("node_subscriptions.json");
        }

        let sub_map_dirty = baseline.is_none_or(|p| {
            !dir.join("node_sub_map.json").is_file()
                || collect_sub_map_entries(&p.proxies) != collect_sub_map_entries(&updated.proxies)
        });
        if sub_map_dirty {
            let mut sub_map: IndexMap<&str, &str> = IndexMap::new();
            for node in &updated.proxies {
                if let Some(sub_id) = node.subscription_id.as_deref() {
                    if !sub_id.trim().is_empty() {
                        sub_map.insert(node.name.as_str(), sub_id);
                    }
                }
            }
            let sub_map_json = serde_json::to_string_pretty(&sub_map)
                .map_err(|e| format!("序列化 node_sub_map.json 失败: {e}"))?;
            write_text_atomic(&dir.join("node_sub_map.json"), &sub_map_json)?;
            written_files.push("node_sub_map.json");
        }

        let origins_dirty = baseline.is_none_or(|p| {
            !dir.join("node_origins.json").is_file()
                || collect_origin_entries(&p.proxies) != collect_origin_entries(&updated.proxies)
        });
        if origins_dirty {
            let mut origin_map: IndexMap<&str, NodeOriginRef> = IndexMap::new();
            for node in &updated.proxies {
                if let (Some(pid), Some(pname)) = (
                    node.origin_profile_id.as_deref(),
                    node.origin_profile_name.as_deref(),
                ) {
                    if !pid.trim().is_empty() && !pname.trim().is_empty() {
                        origin_map.insert(
                            node.name.as_str(),
                            NodeOriginRef {
                                profile_id: pid.to_string(),
                                profile_name: pname.to_string(),
                            },
                        );
                    }
                }
            }
            let origin_json = serde_json::to_string_pretty(&origin_map)
                .map_err(|e| format!("序列化 node_origins.json 失败: {e}"))?;
            write_text_atomic(&dir.join("node_origins.json"), &origin_json)?;
            written_files.push("node_origins.json");
        }

        let original_domains_dirty = baseline.is_none_or(|p| {
            !dir.join("node_original_domains.json").is_file()
                || collect_original_domain_entries(&p.proxies)
                    != collect_original_domain_entries(&updated.proxies)
        });
        if original_domains_dirty {
            let mut original_domains_map: IndexMap<&str, &str> = IndexMap::new();
            for node in &updated.proxies {
                if engine::is_ip_address(&node.server) {
                    if let Some(dom) = node
                        .original_domain
                        .as_deref()
                        .map(str::trim)
                        .filter(|d| !d.is_empty() && !engine::is_ip_address(d))
                    {
                        original_domains_map.insert(node.name.as_str(), dom);
                    }
                }
            }
            let original_domains_json = serde_json::to_string_pretty(&original_domains_map)
                .map_err(|e| format!("序列化 node_original_domains.json 失败: {e}"))?;
            write_text_atomic(
                &dir.join("node_original_domains.json"),
                &original_domains_json,
            )?;
            written_files.push("node_original_domains.json");
        }

        let groups_yaml_dirty = baseline.is_none_or(|p| {
            !dir.join("groups.yaml").is_file()
                || !groups_yaml_content_eq(&p.proxy_groups, &updated.proxy_groups)
        });
        if groups_yaml_dirty {
            write_group_list_file(&dir.join("groups.yaml"), &updated.proxy_groups)?;
            written_files.push("groups.yaml");
        }

        let disabled_groups_dirty = baseline.is_none_or(|p| {
            !dir.join("disabled_groups.json").is_file()
                || !p
                    .proxy_groups
                    .iter()
                    .filter(|g| !g.enabled)
                    .map(|g| g.name.as_str())
                    .eq(updated
                        .proxy_groups
                        .iter()
                        .filter(|g| !g.enabled)
                        .map(|g| g.name.as_str()))
        });
        if disabled_groups_dirty {
            let disabled_names: Vec<&str> = updated
                .proxy_groups
                .iter()
                .filter(|g| !g.enabled)
                .map(|g| g.name.as_str())
                .collect();
            let disabled_json = serde_json::to_string_pretty(&disabled_names)
                .map_err(|e| format!("序列化 disabled_groups.json 失败: {e}"))?;
            write_text_atomic(&dir.join("disabled_groups.json"), &disabled_json)?;
            written_files.push("disabled_groups.json");
        }

        let rules_dirty = baseline
            .is_none_or(|p| !dir.join("rules.json").is_file() || p.rules != updated.rules);
        if rules_dirty {
            let rules_json = serde_json::to_string_pretty(&updated.rules)
                .map_err(|e| format!("序列化 rules.json 失败: {e}"))?;
            write_text_atomic(&dir.join("rules.json"), &rules_json)?;
            written_files.push("rules.json");
        }

        let rule_providers_dirty = baseline.is_none_or(|p| {
            !dir.join("rule_providers.yaml").is_file()
                || p.rule_providers_yaml != updated.rule_providers_yaml
        });
        if rule_providers_dirty {
            write_text_atomic(&dir.join("rule_providers.yaml"), &updated.rule_providers_yaml)?;
            written_files.push("rule_providers.yaml");
        }

        let meta_dirty = baseline.is_none_or(|p| !written_files.is_empty() || p.meta != updated.meta);
        if meta_dirty {
            let meta_json = serde_json::to_string_pretty(&updated.meta)
                .map_err(|e| format!("序列化 meta.json 失败: {e}"))?;
            write_text_atomic(&dir.join("meta.json"), &meta_json)?;
            written_files.push("meta.json");
        }

        Ok((updated, written_files))
    }

    pub fn delete_profile(&self, profile_id: &str) -> Result<(), String> {
        let dir = self.resolve_profile_dir(profile_id)?;
        if dir.exists() {
            fs::remove_dir_all(&dir).map_err(|e| format!("删除配置目录失败: {e}"))?;
        }
        Ok(())
    }
}

fn proxies_content_eq(a: &[ProxyNode], b: &[ProxyNode], source: NodeSource) -> bool {
    let mut sig_a: Vec<(&str, &str, &str, u16, bool, Option<&str>, &str)> = a
        .iter()
        .filter(|n| n.source == source)
        .map(|n| {
            (
                n.name.as_str(),
                n.proxy_type.as_str(),
                n.server.as_str(),
                n.port,
                n.udp,
                n.dialer_proxy.as_deref(),
                n.raw_yaml.as_str(),
            )
        })
        .collect();
    let mut sig_b: Vec<(&str, &str, &str, u16, bool, Option<&str>, &str)> = b
        .iter()
        .filter(|n| n.source == source)
        .map(|n| {
            (
                n.name.as_str(),
                n.proxy_type.as_str(),
                n.server.as_str(),
                n.port,
                n.udp,
                n.dialer_proxy.as_deref(),
                n.raw_yaml.as_str(),
            )
        })
        .collect();
    if sig_a.len() != sig_b.len() {
        return false;
    }
    sig_a.sort_unstable_by_key(|t| t.0);
    sig_b.sort_unstable_by_key(|t| t.0);
    sig_a == sig_b
}

fn collect_sub_map_entries(proxies: &[ProxyNode]) -> Vec<(&str, &str)> {
    let mut out: Vec<(&str, &str)> = proxies
        .iter()
        .filter_map(|n| {
            let sid = n.subscription_id.as_deref()?.trim();
            if sid.is_empty() {
                None
            } else {
                Some((n.name.as_str(), sid))
            }
        })
        .collect();
    out.sort_unstable_by_key(|t| t.0);
    out
}

fn collect_origin_entries(proxies: &[ProxyNode]) -> Vec<(&str, &str, &str)> {
    let mut out: Vec<(&str, &str, &str)> = proxies
        .iter()
        .filter_map(|n| {
            let pid = n.origin_profile_id.as_deref()?.trim();
            let pname = n.origin_profile_name.as_deref()?.trim();
            if pid.is_empty() || pname.is_empty() {
                None
            } else {
                Some((n.name.as_str(), pid, pname))
            }
        })
        .collect();
    out.sort_unstable_by_key(|t| t.0);
    out
}

fn collect_original_domain_entries(proxies: &[ProxyNode]) -> Vec<(&str, &str)> {
    let mut out: Vec<(&str, &str)> = proxies
        .iter()
        .filter_map(|n| {
            if !engine::is_ip_address(&n.server) {
                return None;
            }
            let dom = n
                .original_domain
                .as_deref()
                .map(str::trim)
                .filter(|d| !d.is_empty() && !engine::is_ip_address(d))?;
            Some((n.name.as_str(), dom))
        })
        .collect();
    out.sort_unstable_by_key(|t| t.0);
    out
}

fn groups_yaml_content_eq(a: &[ProxyGroupEntry], b: &[ProxyGroupEntry]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b.iter()).all(|(ga, gb)| {
        ga.name == gb.name
            && ga.group_type == gb.group_type
            && ga.proxies == gb.proxies
            && ga.url == gb.url
            && ga.interval == gb.interval
            && ga.raw_yaml == gb.raw_yaml
    })
}

fn write_proxy_list_file(path: &Path, nodes: &[&ProxyNode]) -> Result<(), String> {
    let mut seq: Vec<serde_yaml_ng::Value> = Vec::with_capacity(nodes.len());
    for node in nodes {
        if let Ok(mut map) = yaml_codec::parse_map(&node.raw_yaml) {
            if !map.is_empty() {
                map.shift_remove("originalDomain");
                map.shift_remove("original_domain");
                map.shift_remove("original-domain");
                seq.push(yaml_codec::map_to_value(&map));
                continue;
            }
        }
        let mut fallback = YamlMap::new();
        fallback.insert(
            "name".to_string(),
            serde_yaml_ng::Value::String(node.name.clone()),
        );
        fallback.insert(
            "type".to_string(),
            serde_yaml_ng::Value::String(node.proxy_type.clone()),
        );
        fallback.insert(
            "server".to_string(),
            serde_yaml_ng::Value::String(node.server.clone()),
        );
        fallback.insert(
            "port".to_string(),
            serde_yaml_ng::Value::Number(serde_yaml_ng::Number::from(node.port)),
        );
        fallback.insert("udp".to_string(), serde_yaml_ng::Value::Bool(node.udp));
        if let Some(dp) = node.dialer_proxy.as_deref() {
            if !dp.trim().is_empty() {
                fallback.insert(
                    "dialer-proxy".to_string(),
                    serde_yaml_ng::Value::String(dp.to_string()),
                );
            }
        }
        seq.push(yaml_codec::map_to_value(&fallback));
    }

    let mut root = YamlMap::new();
    root.insert("proxies".to_string(), serde_yaml_ng::Value::Sequence(seq));
    write_text_atomic(path, &yaml_codec::dump_map(&root))
}

fn read_proxy_list_file(path: &Path, source: NodeSource) -> Vec<ProxyNode> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(root) = yaml_codec::parse_map(&raw) else {
        return Vec::new();
    };
    let Some(serde_yaml_ng::Value::Sequence(seq)) = root.get("proxies") else {
        return Vec::new();
    };

    seq.iter()
        .filter_map(|item| {
            let map = yaml_codec::value_to_map(item)?;
            engine::map_to_proxy_node(&map, source, None)
        })
        .collect()
}

fn write_group_list_file(path: &Path, groups: &[ProxyGroupEntry]) -> Result<(), String> {
    let mut seq: Vec<serde_yaml_ng::Value> = Vec::with_capacity(groups.len());
    for g in groups {
        let mut map = yaml_codec::parse_map(&g.raw_yaml).unwrap_or_default();
        map.insert(
            "name".to_string(),
            serde_yaml_ng::Value::String(g.name.clone()),
        );
        map.insert(
            "type".to_string(),
            serde_yaml_ng::Value::String(g.group_type.clone()),
        );
        let proxies_seq: Vec<serde_yaml_ng::Value> = g
            .proxies
            .iter()
            .map(|p| serde_yaml_ng::Value::String(p.clone()))
            .collect();
        map.insert(
            "proxies".to_string(),
            serde_yaml_ng::Value::Sequence(proxies_seq),
        );
        if let Some(u) = g.url.as_deref() {
            if !u.trim().is_empty() {
                map.insert("url".to_string(), serde_yaml_ng::Value::String(u.to_string()));
            }
        }
        if let Some(interval) = g.interval {
            map.insert(
                "interval".to_string(),
                serde_yaml_ng::Value::Number(serde_yaml_ng::Number::from(interval)),
            );
        }
        seq.push(yaml_codec::map_to_value(&map));
    }

    let mut root = YamlMap::new();
    root.insert(
        "proxy-groups".to_string(),
        serde_yaml_ng::Value::Sequence(seq),
    );
    write_text_atomic(path, &yaml_codec::dump_map(&root))
}

fn read_group_list_file(path: &Path) -> Vec<ProxyGroupEntry> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(root) = yaml_codec::parse_map(&raw) else {
        return Vec::new();
    };
    let Some(serde_yaml_ng::Value::Sequence(seq)) = root.get("proxy-groups") else {
        return Vec::new();
    };

    seq.iter()
        .filter_map(|item| {
            let map = yaml_codec::value_to_map(item)?;
            engine::map_to_proxy_group(&map)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_storage_profile_roundtrip_and_legacy_settings_compat() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "configbox_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let mgr = StorageManager::with_root(tmp_dir.clone(), true);

        // Verify legacy settings.json with extra fields loads cleanly with sub_running = true
        let legacy_json = r#"{
            "subPort": 0,
            "activeProfileId": "prof_abc",
            "closeToTray": true,
            "legacyField": "ignored"
        }"#;
        write_text_atomic(&tmp_dir.join("settings.json"), legacy_json).unwrap();
        let loaded_settings = mgr.load_settings();
        assert_eq!(loaded_settings.sub_port, 17890);
        assert!(loaded_settings.sub_running);
        assert_eq!(loaded_settings.active_profile_id, "prof_abc");

        let mut p = engine::create_blank_profile("测试配置", true);
        let nodes = engine::parse_nodes_from_yaml(
            "- {name: HK-01, type: ss, server: 1.2.3.4, port: 8388, cipher: aes-128-gcm, password: pwd}",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        p.proxies = nodes;
        let saved = mgr.save_profile(&p).unwrap();

        let loaded = mgr.load_profile(&saved.meta.id).unwrap();
        assert_eq!(loaded.meta.name, "测试配置");
        assert_eq!(loaded.proxies.len(), 1);
        assert_eq!(loaded.proxies[0].name, "HK-01");
        assert_eq!(loaded.proxies[0].source, NodeSource::Custom);

        mgr.delete_profile(&saved.meta.id).unwrap();
        assert!(mgr.load_profile(&saved.meta.id).is_none());

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_boxconfig_exe_dir_resolution_and_layout() {
        assert_eq!(
            strip_windows_verbatim(PathBuf::from(r"\\?\D:\PortableApps\BoxConfig")),
            PathBuf::from(r"D:\PortableApps\BoxConfig")
        );
        assert_eq!(
            strip_windows_verbatim(PathBuf::from(r"\\?\UNC\Nas\Share\BoxConfig")),
            PathBuf::from(r"\\Nas\Share\BoxConfig")
        );

        #[cfg(windows)]
        {
            let win_exe = Path::new(r"\\?\D:\PortableApps\ConfigBox.exe");
            assert_eq!(
                resolve_exe_host_dir(win_exe),
                Some(PathBuf::from(r"D:\PortableApps"))
            );
        }

        let mac_app_exe =
            Path::new("/Users/tester/Desktop/ConfigBox.app/Contents/MacOS/ConfigBox");
        assert_eq!(
            resolve_exe_host_dir(mac_app_exe),
            Some(PathBuf::from("/Users/tester/Desktop"))
        );

        let linux_exe = Path::new("/opt/tools/ConfigBox");
        assert_eq!(
            resolve_exe_host_dir(linux_exe),
            Some(PathBuf::from("/opt/tools"))
        );

        let host_tmp = std::env::temp_dir().join(format!(
            "configbox_host_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let box_dir = host_tmp.join(CONFIG_DIR_NAME);
        assert!(probe_writable_dir(&box_dir));
        assert!(box_dir.is_dir());

        let mgr = StorageManager::with_root(box_dir.clone(), true);
        assert!(mgr.is_portable());
        assert!(mgr.data_dir_string().ends_with("BoxConfig"));
        assert_eq!(
            mgr.runtime_yaml_path(),
            box_dir.join("runtime").join("active.yaml")
        );
        let settings = mgr.load_settings();
        assert_eq!(settings.sub_port, 17890);
        assert!(settings.sub_running);
        assert!(box_dir.join("settings.json").is_file());
        assert!(box_dir.join("profiles").is_dir());
        assert!(box_dir.join("runtime").is_dir());

        let _ = fs::remove_dir_all(&host_tmp);
    }

    #[test]
    fn test_save_and_load_profile_preserves_deterministic_node_and_group_ids() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "configbox_det_id_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let mgr = StorageManager::with_root(tmp_dir.clone(), true);

        let raw_clash = r#"mixed-port: 7890
proxies:
  - name: "香港 VLESS 01"
    type: vless
    server: hk01.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    tls: true
    udp: true
  - name: "日本 Trojan 02"
    type: trojan
    server: jp02.example.com
    port: 443
    password: secret
    udp: true
proxy-groups:
  - name: "🚀 节点选择"
    type: select
    proxies:
      - "♻️ 自动测速"
      - "香港 VLESS 01"
      - "日本 Trojan 02"
      - DIRECT
  - name: "♻️ 自动测速"
    type: url-test
    url: https://www.gstatic.com/generate_204
    interval: 300
    proxies:
      - "香港 VLESS 01"
      - "日本 Trojan 02"
rules:
  - MATCH,🚀 节点选择
"#;

        let mut split = engine::split_config(raw_clash, "ID 稳定性测试", "").unwrap();
        let custom_nodes = engine::parse_nodes_from_yaml(
            "- {name: 自建家宽, type: socks5, server: home.example.com, port: 1080, udp: true}",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        split.proxies.extend(custom_nodes);

        let saved = mgr.save_profile(&split).unwrap();
        let loaded1 = mgr.load_profile(&saved.meta.id).unwrap();
        let loaded2 = mgr.load_profile(&saved.meta.id).unwrap();

        assert_eq!(saved.proxies.len(), 3);
        assert_eq!(loaded1.proxies.len(), 3);
        for i in 0..3 {
            assert_eq!(split.proxies[i].id, saved.proxies[i].id);
            assert_eq!(saved.proxies[i].id, loaded1.proxies[i].id);
            assert_eq!(loaded1.proxies[i].id, loaded2.proxies[i].id);
        }

        assert_eq!(saved.proxy_groups.len(), 2);
        for i in 0..2 {
            assert_eq!(split.proxy_groups[i].id, saved.proxy_groups[i].id);
            assert_eq!(saved.proxy_groups[i].id, loaded1.proxy_groups[i].id);
            assert_eq!(loaded1.proxy_groups[i].id, loaded2.proxy_groups[i].id);
        }

        let pool1 = engine::build_global_node_pool(std::slice::from_ref(&loaded1));
        let pool2 = engine::build_global_node_pool(std::slice::from_ref(&loaded2));
        assert_eq!(pool1.len(), 3);
        for i in 0..3 {
            assert_eq!(pool1[i].key, pool2[i].key);
        }

        // Verify duplicate raw names across proxies.yaml and custom_proxies.yaml disambiguate cleanly
        let prof_dir = tmp_dir.join("profiles").join(&saved.meta.id);
        write_text_atomic(
            &prof_dir.join("proxies.yaml"),
            "proxies:\n  - {name: DupNode, type: trojan, server: a.example.com, port: 443, password: p1}\n",
        )
        .unwrap();
        write_text_atomic(
            &prof_dir.join("custom_proxies.yaml"),
            "proxies:\n  - {name: DupNode, type: trojan, server: b.example.com, port: 443, password: p2}\n",
        )
        .unwrap();

        let dedup_loaded = mgr.load_profile(&saved.meta.id).unwrap();
        assert_eq!(dedup_loaded.proxies.len(), 2);
        assert_ne!(dedup_loaded.proxies[0].name, dedup_loaded.proxies[1].name);
        assert_ne!(dedup_loaded.proxies[0].id, dedup_loaded.proxies[1].id);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_node_original_domains_sidecar_persistence_for_sub_and_custom_nodes() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "configbox_orig_dom_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let mgr = StorageManager::with_root(tmp_dir.clone(), true);

        let raw_clash = r#"proxies:
  - name: "香港订阅节点"
    type: vless
    server: hk01.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    tls: true
    udp: true
"#;
        let mut split = engine::split_config(raw_clash, "原域名持久化测试", "").unwrap();
        let custom_nodes = engine::parse_nodes_from_yaml(
            "- {name: 自建节点, type: trojan, server: custom.example.com, port: 443, password: sec}",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        split.proxies.extend(custom_nodes);

        // Convert both nodes: Domain -> 1.1.1.1 -> 1.0.0.1, then rename first node
        let ip_sub = engine::replace_node_server_with_ip(&split.proxies[0], "1.1.1.1");
        let ip_sub_2 = engine::replace_node_server_with_ip(&ip_sub, "1.0.0.1");
        let ip_sub_renamed = engine::update_node_basic_fields(
            &ip_sub_2,
            "香港订阅节点 · 改名",
            &ip_sub_2.server,
            ip_sub_2.port,
            ip_sub_2.udp,
            None,
        );
        let ip_custom = engine::replace_node_server_with_ip(&split.proxies[1], "203.0.113.9");
        split.proxies = vec![ip_sub_renamed, ip_custom];

        let saved = mgr.save_profile(&split).unwrap();
        let prof_dir = tmp_dir.join("profiles").join(&saved.meta.id);
        let sidecar_raw =
            fs::read_to_string(prof_dir.join("node_original_domains.json")).unwrap();
        let sidecar_map: HashMap<String, String> = serde_json::from_str(&sidecar_raw).unwrap();
        assert_eq!(
            sidecar_map.get("香港订阅节点 · 改名").map(String::as_str),
            Some("hk01.example.com")
        );
        assert_eq!(
            sidecar_map.get("自建节点").map(String::as_str),
            Some("custom.example.com")
        );
        assert!(!sidecar_map.contains_key("香港订阅节点"));

        // Verify proxies.yaml and custom_proxies.yaml never contain originalDomain
        let sub_yaml_raw = fs::read_to_string(prof_dir.join("proxies.yaml")).unwrap();
        let custom_yaml_raw = fs::read_to_string(prof_dir.join("custom_proxies.yaml")).unwrap();
        assert!(!sub_yaml_raw.contains("original"));
        assert!(!custom_yaml_raw.contains("original"));

        let loaded = mgr.load_profile(&saved.meta.id).unwrap();
        assert_eq!(loaded.proxies.len(), 2);
        assert_eq!(
            loaded.proxies[0].original_domain.as_deref(),
            Some("hk01.example.com")
        );
        assert_eq!(
            loaded.proxies[1].original_domain.as_deref(),
            Some("custom.example.com")
        );

        // Restoring first node and saving removes it from node_original_domains.json
        let mut after_restore = loaded.clone();
        after_restore.proxies[0] = engine::restore_node_domain(&loaded.proxies[0]).unwrap();
        mgr.save_profile(&after_restore).unwrap();
        let reloaded = mgr.load_profile(&saved.meta.id).unwrap();
        assert_eq!(reloaded.proxies[0].server, "hk01.example.com");
        assert_eq!(reloaded.proxies[0].original_domain, None);
        assert_eq!(
            reloaded.proxies[1].original_domain.as_deref(),
            Some("custom.example.com")
        );

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_save_profile_diff_writes_only_dirty_sections_and_roundtrips() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "configbox_diff_save_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let mgr = StorageManager::with_root(tmp_dir.clone(), true);

        let raw_clash = r#"mixed-port: 7890
proxies:
  - name: "Node-A"
    type: trojan
    server: a.example.com
    port: 443
    password: p1
  - name: "Node-B"
    type: trojan
    server: b.example.com
    port: 443
    password: p2
proxy-groups:
  - name: "🚀 节点选择"
    type: select
    proxies:
      - "Node-A"
      - "Node-B"
      - DIRECT
  - name: "🤖 AI"
    type: select
    proxies:
      - "Node-B"
rules:
  - DOMAIN-SUFFIX,openai.com,🤖 AI
  - MATCH,🚀 节点选择
"#;
        let initial = engine::split_config(raw_clash, "增量保存测试", "").unwrap();
        let (saved0, files0) = mgr.save_profile_diff_with_report(None, &initial).unwrap();
        assert_eq!(files0.len(), 13);

        // 1. Toggle rule enabled -> writes ONLY rules.json + meta.json
        let mut next1 = saved0.clone();
        next1.rules[0].enabled = false;
        let (saved1, files1) = mgr.save_profile_diff_with_report(Some(&saved0), &next1).unwrap();
        assert_eq!(files1, vec!["rules.json", "meta.json"]);
        assert!(!mgr.load_profile(&saved1.meta.id).unwrap().rules[0].enabled);

        // 2. Toggle group enabled -> writes ONLY disabled_groups.json + meta.json
        let mut next2 = saved1.clone();
        next2.proxy_groups[1].enabled = false;
        let (saved2, files2) = mgr.save_profile_diff_with_report(Some(&saved1), &next2).unwrap();
        assert_eq!(files2, vec!["disabled_groups.json", "meta.json"]);
        assert!(!mgr.load_profile(&saved2.meta.id).unwrap().proxy_groups[1].enabled);

        // 3. Edit base_config_yaml -> writes ONLY base.yaml + meta.json
        let mut next3 = saved2.clone();
        next3.base_config_yaml = "mixed-port: 7891\nallow-lan: true\n".to_string();
        let (saved3, files3) = mgr.save_profile_diff_with_report(Some(&saved2), &next3).unwrap();
        assert_eq!(files3, vec!["base.yaml", "meta.json"]);
        assert!(mgr.load_profile(&saved3.meta.id).unwrap().base_config_yaml.contains("7891"));

        // 4. Reorder nodes -> writes ONLY node_order.json + meta.json
        let mut next4 = saved3.clone();
        next4.proxies.swap(0, 1);
        let (saved4, files4) = mgr.save_profile_diff_with_report(Some(&saved3), &next4).unwrap();
        assert_eq!(files4, vec!["node_order.json", "meta.json"]);
        let reloaded4 = mgr.load_profile(&saved4.meta.id).unwrap();
        assert_eq!(reloaded4.proxies[0].name, "Node-B");
        assert_eq!(reloaded4.proxies[1].name, "Node-A");

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_v2_workspace_load_and_non_destructive_v1_migration() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "configbox_v2_mig_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let mgr = StorageManager::with_root(tmp_dir.clone(), true);

        let v1_yaml = r#"proxies:
  - name: "Legacy-HK"
    type: trojan
    server: hk.example.com
    port: 443
    password: pwd
proxy-groups:
  - name: "🚀 节点选择"
    type: select
    proxies:
      - "Legacy-HK"
      - DIRECT
rules:
  - MATCH,🚀 节点选择
"#;
        let v1 = engine::split_config(v1_yaml, "旧主力", "https://example.com/legacy.yaml").unwrap();
        let saved_v1 = mgr.save_profile(&v1).unwrap();
        let mut s = mgr.load_settings();
        s.active_profile_id = saved_v1.meta.id.clone();
        mgr.save_settings(&s).unwrap();

        let (ws, loaded_settings) = mgr.load_or_migrate_v2();
        assert_eq!(ws.schema_version, 2);
        assert_eq!(ws.nodes.len(), 1);
        assert_eq!(ws.nodes[0].name, "Legacy-HK");
        assert_eq!(ws.templates.len(), 1);
        assert_eq!(ws.outputs.len(), 1);
        assert_eq!(loaded_settings.active_output_id, saved_v1.meta.id);
        assert!(mgr.v2_workspace_path().is_file());
        // Legacy v1 directory remains intact
        assert!(mgr.load_profile(&saved_v1.meta.id).is_some());

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
