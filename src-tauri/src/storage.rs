use crate::engine;
use crate::models::{
    DesktopSettings, NodeSource, NodeSubscription, ProfileMeta, ProxyGroupEntry, ProxyNode,
    RuleEntry, SplitProfile,
};
use crate::yaml_codec::{self, YamlMap};
use base64::{engine::general_purpose, Engine as _};
use indexmap::IndexMap;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const MAX_UNDO_STEPS: usize = 50;
const MAX_ZIP_ENTRY_BYTES: u64 = 32 * 1024 * 1024;
pub const CONFIG_DIR_NAME: &str = "BoxConfig";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NodeOriginRef {
    profile_id: String,
    profile_name: String,
}

#[derive(Debug, Clone, Default)]
pub struct ProfileHistory {
    pub undo: VecDeque<SplitProfile>,
    pub redo: VecDeque<SplitProfile>,
    pub previous_yaml: String,
}

pub struct StorageManager {
    data_root: PathBuf,
    profiles_root: PathBuf,
    portable: bool,
    histories: HashMap<String, ProfileHistory>,
}

fn safe_id_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-zA-Z0-9_-]+$").expect("valid safe id regex"))
}

fn safe_filename_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-zA-Z0-9._-]+$").expect("valid filename regex"))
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
            histories: HashMap::new(),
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
                if parsed.doh_url.trim().is_empty() {
                    parsed.doh_url = "https://223.5.5.5/resolve".to_string();
                }
                if parsed.lan_token.trim().is_empty() {
                    parsed.lan_token = DesktopSettings::default().lan_token;
                }
                if parsed.theme.trim().is_empty() {
                    parsed.theme = "light".to_string();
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

        let disabled_groups: HashSet<String> = fs::read_to_string(dir.join("disabled_groups.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
            .unwrap_or_default()
            .into_iter()
            .collect();

        let groups: Vec<ProxyGroupEntry> = read_group_list_file(&dir.join("groups.yaml"))
            .into_iter()
            .map(|mut g| {
                g.enabled = !disabled_groups.contains(&g.name);
                g
            })
            .collect();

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
        let mut updated = profile.clone();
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
        fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败: {e}"))?;

        let meta_json = serde_json::to_string_pretty(&updated.meta)
            .map_err(|e| format!("序列化 meta.json 失败: {e}"))?;
        write_text_atomic(&dir.join("meta.json"), &meta_json)?;
        write_text_atomic(&dir.join("base.yaml"), &updated.base_config_yaml)?;

        let sub_nodes: Vec<&ProxyNode> = updated
            .proxies
            .iter()
            .filter(|n| n.source == NodeSource::Subscription)
            .collect();
        let custom_nodes: Vec<&ProxyNode> = updated
            .proxies
            .iter()
            .filter(|n| n.source == NodeSource::Custom)
            .collect();

        write_proxy_list_file(&dir.join("proxies.yaml"), &sub_nodes)?;
        write_proxy_list_file(&dir.join("custom_proxies.yaml"), &custom_nodes)?;

        let order_names: Vec<&str> = updated.proxies.iter().map(|n| n.name.as_str()).collect();
        let order_json = serde_json::to_string_pretty(&order_names)
            .map_err(|e| format!("序列化 node_order.json 失败: {e}"))?;
        write_text_atomic(&dir.join("node_order.json"), &order_json)?;

        let subs_json = serde_json::to_string_pretty(&updated.node_subscriptions)
            .map_err(|e| format!("序列化 node_subscriptions.json 失败: {e}"))?;
        write_text_atomic(&dir.join("node_subscriptions.json"), &subs_json)?;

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

        write_group_list_file(&dir.join("groups.yaml"), &updated.proxy_groups)?;

        let disabled_names: Vec<&str> = updated
            .proxy_groups
            .iter()
            .filter(|g| !g.enabled)
            .map(|g| g.name.as_str())
            .collect();
        let disabled_json = serde_json::to_string_pretty(&disabled_names)
            .map_err(|e| format!("序列化 disabled_groups.json 失败: {e}"))?;
        write_text_atomic(&dir.join("disabled_groups.json"), &disabled_json)?;

        let rules_json = serde_json::to_string_pretty(&updated.rules)
            .map_err(|e| format!("序列化 rules.json 失败: {e}"))?;
        write_text_atomic(&dir.join("rules.json"), &rules_json)?;

        write_text_atomic(&dir.join("rule_providers.yaml"), &updated.rule_providers_yaml)?;

        Ok(updated)
    }

    pub fn delete_profile(&mut self, profile_id: &str) -> Result<(), String> {
        let dir = self.resolve_profile_dir(profile_id)?;
        if dir.exists() {
            fs::remove_dir_all(&dir).map_err(|e| format!("删除配置目录失败: {e}"))?;
        }
        self.histories.remove(profile_id);
        Ok(())
    }

    // --- Undo / Redo & Live Diff Tracking ---

    pub fn ensure_history(&mut self, profile_id: &str, current_compiled: &str) {
        let entry = self
            .histories
            .entry(profile_id.to_string())
            .or_insert_with(|| ProfileHistory {
                undo: VecDeque::new(),
                redo: VecDeque::new(),
                previous_yaml: current_compiled.to_string(),
            });
        if entry.previous_yaml.is_empty() && !current_compiled.is_empty() {
            entry.previous_yaml = current_compiled.to_string();
        }
    }

    pub fn record_mutation(&mut self, before: &SplitProfile, after_compiled: &str) {
        let before_compiled = engine::compile_config(before);
        let hist = self
            .histories
            .entry(before.meta.id.clone())
            .or_insert_with(ProfileHistory::default);

        if hist.undo.len() >= MAX_UNDO_STEPS {
            hist.undo.pop_front();
        }
        hist.undo.push_back(before.clone());
        hist.redo.clear();
        if before_compiled != after_compiled || hist.previous_yaml.is_empty() {
            hist.previous_yaml = before_compiled;
        }
    }

    pub fn undo(&mut self, current: &SplitProfile) -> Result<SplitProfile, String> {
        let current_compiled = engine::compile_config(current);
        let target_state = {
            let hist = self
                .histories
                .get_mut(&current.meta.id)
                .ok_or_else(|| "无可撤销操作".to_string())?;
            let prev = hist
                .undo
                .pop_back()
                .ok_or_else(|| "无可撤销操作".to_string())?;
            if hist.redo.len() >= MAX_UNDO_STEPS {
                hist.redo.pop_front();
            }
            hist.redo.push_back(current.clone());
            hist.previous_yaml = current_compiled;
            prev
        };
        self.save_profile(&target_state)
    }

    pub fn redo(&mut self, current: &SplitProfile) -> Result<SplitProfile, String> {
        let current_compiled = engine::compile_config(current);
        let target_state = {
            let hist = self
                .histories
                .get_mut(&current.meta.id)
                .ok_or_else(|| "无可重做操作".to_string())?;
            let next = hist
                .redo
                .pop_back()
                .ok_or_else(|| "无可重做操作".to_string())?;
            if hist.undo.len() >= MAX_UNDO_STEPS {
                hist.undo.pop_front();
            }
            hist.undo.push_back(current.clone());
            hist.previous_yaml = current_compiled;
            next
        };
        self.save_profile(&target_state)
    }

    pub fn history_flags(&self, profile_id: &str, fallback_yaml: &str) -> (String, bool, bool) {
        match self.histories.get(profile_id) {
            Some(h) => {
                let prev = if h.previous_yaml.is_empty() {
                    fallback_yaml.to_string()
                } else {
                    h.previous_yaml.clone()
                };
                (prev, !h.undo.is_empty(), !h.redo.is_empty())
            }
            None => (fallback_yaml.to_string(), false, false),
        }
    }

    // --- `.configbox` Portable ZIP Backup Export & Import ---

    pub fn export_backup_base64(&self) -> Result<String, String> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zip = ZipWriter::new(&mut cursor);
            let options = SimpleFileOptions::default()
                .compression_method(CompressionMethod::Deflated)
                .unix_permissions(0o644);

            if let Ok(profile_dirs) = fs::read_dir(&self.profiles_root) {
                let mut sorted_dirs: Vec<PathBuf> = profile_dirs
                    .filter_map(|e| e.ok().map(|x| x.path()))
                    .filter(|p| p.is_dir())
                    .collect();
                sorted_dirs.sort();

                for pdir in sorted_dirs {
                    let Some(pid) = pdir.file_name().and_then(|s| s.to_str()) else {
                        continue;
                    };
                    if !safe_id_regex().is_match(pid) {
                        continue;
                    }
                    let Ok(files) = fs::read_dir(&pdir) else {
                        continue;
                    };
                    let mut sorted_files: Vec<PathBuf> = files
                        .filter_map(|e| e.ok().map(|x| x.path()))
                        .filter(|p| p.is_file())
                        .collect();
                    sorted_files.sort();

                    for fpath in sorted_files {
                        let Some(fname) = fpath.file_name().and_then(|s| s.to_str()) else {
                            continue;
                        };
                        if fname.starts_with('.') || fname.ends_with(".tmp") {
                            continue;
                        }
                        let bytes =
                            fs::read(&fpath).map_err(|e| format!("读取文件失败 ({fname}): {e}"))?;
                        let archive_path = format!("profiles/{pid}/{fname}");
                        zip.start_file(archive_path, options)
                            .map_err(|e| format!("写入备份包条目失败: {e}"))?;
                        zip.write_all(&bytes)
                            .map_err(|e| format!("写入备份包数据失败: {e}"))?;
                    }
                }
            }

            zip.finish()
                .map_err(|e| format!("完成 ZIP 打包失败: {e}"))?;
        }

        let raw_zip = cursor.into_inner();
        Ok(general_purpose::STANDARD.encode(raw_zip))
    }

    pub fn import_backup_base64(&mut self, data_b64: &str, merge: bool) -> Result<usize, String> {
        let trimmed = data_b64.trim();
        let payload = match trimmed.find(";base64,") {
            Some(idx) => &trimmed[idx + ";base64,".len()..],
            None => trimmed,
        };
        let clean: String = payload.chars().filter(|c| !c.is_whitespace()).collect();
        if clean.is_empty() {
            return Err("备份数据为空".to_string());
        }

        let zip_bytes = general_purpose::STANDARD
            .decode(&clean)
            .or_else(|_| general_purpose::STANDARD_NO_PAD.decode(&clean))
            .or_else(|_| general_purpose::URL_SAFE_NO_PAD.decode(&clean))
            .map_err(|e| format!("Base64 解码失败: {e}"))?;

        let mut archive = ZipArchive::new(Cursor::new(zip_bytes))
            .map_err(|e| format!("无效的 .configbox 备份压缩包: {e}"))?;

        // Stage 1: Validate all entries in memory (anti-zip-slip + anti-zip-bomb) BEFORE touching disk
        let mut extracted_files: Vec<(String, String, Vec<u8>)> = Vec::new();
        let mut touched_profiles: HashSet<String> = HashSet::new();

        for i in 0..archive.len() {
            let mut file = archive
                .by_index(i)
                .map_err(|e| format!("读取压缩包条目失败: {e}"))?;

            if file.is_dir() {
                continue;
            }
            if file.size() > MAX_ZIP_ENTRY_BYTES {
                return Err("备份包单个文件超出 32MB 安全上限".to_string());
            }

            let raw_name = file.name().replace('\\', "/");
            let Some((pid, fname)) = validate_backup_entry_path(&raw_name)? else {
                continue;
            };

            let mut buf = Vec::with_capacity(file.size() as usize);
            file.by_ref()
                .take(MAX_ZIP_ENTRY_BYTES + 1)
                .read_to_end(&mut buf)
                .map_err(|e| format!("解压条目失败 ({raw_name}): {e}"))?;
            if buf.len() as u64 > MAX_ZIP_ENTRY_BYTES {
                return Err("解压数据超出安全大小限制".to_string());
            }

            touched_profiles.insert(pid.clone());
            extracted_files.push((pid, fname, buf));
        }

        if touched_profiles.is_empty() {
            return Err("备份包中未找到有效的 profiles 配置数据".to_string());
        }

        // Stage 2: If overwrite mode (`merge == false`), clear existing profiles only after validation passed
        if !merge {
            if let Ok(entries) = fs::read_dir(&self.profiles_root) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_dir() {
                        let _ = fs::remove_dir_all(&path);
                    }
                }
            }
            self.histories.clear();
        } else {
            for pid in &touched_profiles {
                self.histories.remove(pid);
            }
        }

        // Stage 3: Write validated files atomically
        for (pid, fname, bytes) in extracted_files {
            let target = self.profiles_root.join(&pid).join(&fname);
            write_bytes_atomic(&target, &bytes)?;
        }

        Ok(touched_profiles.len())
    }
}

/// Validates a relative path inside `.configbox` ZIP against zip-slip (`..`, absolute roots, drive prefixes).
/// Accepts `profiles/<safe_id>/<safe_file>` or `<safe_id>/<safe_file>`.
pub fn validate_backup_entry_path(raw_path: &str) -> Result<Option<(String, String)>, String> {
    let normalized = raw_path.replace('\\', "/");
    let trimmed = normalized.trim_start_matches("./");
    if trimmed.is_empty() {
        return Ok(None);
    }

    let p = Path::new(trimmed);
    let mut parts: Vec<String> = Vec::new();
    for comp in p.components() {
        match comp {
            Component::Normal(os) => {
                let s = os
                    .to_str()
                    .ok_or_else(|| "备份包包含非法字符路径".to_string())?;
                if s.contains(':') || s.contains('\0') {
                    return Err(format!("拦截非法备份路径: {raw_path}"));
                }
                parts.push(s.to_string());
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("拦截不安全的路径穿越条目 (Zip-Slip): {raw_path}"));
            }
        }
    }

    let (pid, fname) = match parts.as_slice() {
        [p0, pid, fname] if p0 == "profiles" => (pid.clone(), fname.clone()),
        [pid, fname] if pid != "profiles" => (pid.clone(), fname.clone()),
        [single] if single == "settings.json" => return Ok(None),
        _ => return Ok(None),
    };

    if fname.starts_with('.') {
        return Ok(None);
    }
    if !safe_id_regex().is_match(&pid) {
        return Err(format!("拦截非法配置目录 ID: {pid}"));
    }
    if !safe_filename_regex().is_match(&fname) || fname == ".." || fname == "." {
        return Err(format!("拦截非法配置文件名: {fname}"));
    }

    Ok(Some((pid, fname)))
}

fn write_proxy_list_file(path: &Path, nodes: &[&ProxyNode]) -> Result<(), String> {
    let mut seq: Vec<serde_yaml_ng::Value> = Vec::with_capacity(nodes.len());
    for node in nodes {
        if let Ok(map) = yaml_codec::parse_map(&node.raw_yaml) {
            if !map.is_empty() {
                seq.push(yaml_codec::map_to_value(&map));
                continue;
            }
        }
        // Fallback minimal map if raw_yaml was empty/malformed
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
    fn test_zip_slip_validation() {
        assert!(validate_backup_entry_path("../../etc/passwd").is_err());
        assert!(validate_backup_entry_path("profiles/../../evil/meta.json").is_err());
        assert!(validate_backup_entry_path("/abs/path/meta.json").is_err());
        assert!(validate_backup_entry_path("profiles/bad$id/meta.json").is_err());

        let ok1 = validate_backup_entry_path("profiles/abc_123/meta.json").unwrap();
        assert_eq!(ok1, Some(("abc_123".to_string(), "meta.json".to_string())));

        let ok2 = validate_backup_entry_path("abc-456/proxies.yaml").unwrap();
        assert_eq!(
            ok2,
            Some(("abc-456".to_string(), "proxies.yaml".to_string()))
        );
    }

    #[test]
    fn test_storage_roundtrip_undo_and_backup() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "configbox_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let mut mgr = StorageManager::with_root(tmp_dir.clone(), true);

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

        // Undo & Redo
        let mut mutated = loaded.clone();
        mutated.meta.name = "改名后".to_string();
        let saved2 = mgr.save_profile(&mutated).unwrap();
        let compiled2 = engine::compile_config(&saved2);
        mgr.record_mutation(&loaded, &compiled2);

        let undone = mgr.undo(&saved2).unwrap();
        assert_eq!(undone.meta.name, "测试配置");
        let redone = mgr.redo(&undone).unwrap();
        assert_eq!(redone.meta.name, "改名后");

        // Backup export & overwrite import
        let b64 = mgr.export_backup_base64().unwrap();
        assert!(!b64.is_empty());

        let tmp_dir2 = std::env::temp_dir().join(format!(
            "configbox_test_restore_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let mut mgr2 = StorageManager::with_root(tmp_dir2.clone(), false);
        let count = mgr2.import_backup_base64(&b64, false).unwrap();
        assert_eq!(count, 1);
        let restored = mgr2.load_profile(&saved.meta.id).unwrap();
        assert_eq!(restored.proxies.len(), 1);

        let _ = fs::remove_dir_all(&tmp_dir);
        let _ = fs::remove_dir_all(&tmp_dir2);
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
        assert!(box_dir.join("settings.json").is_file());
        assert!(box_dir.join("profiles").is_dir());
        assert!(box_dir.join("runtime").is_dir());

        let _ = fs::remove_dir_all(&host_tmp);
    }
}
