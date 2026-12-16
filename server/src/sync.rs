use crate::models::{new_short_id, SplitProfile, WorkspaceData, WorkspaceSnapshot};
use crate::speedtest;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::{oneshot, Mutex as AsyncMutex};

pub type SyncEventCallback = Arc<dyn Fn(&str, Value) + Send + Sync + 'static>;

pub fn current_sync_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "windows"
    }
}

pub fn now_rfc3339_utc() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    unix_secs_to_rfc3339(secs)
}

pub fn unix_secs_to_rfc3339(secs: i64) -> String {
    let s = secs.max(0);
    let days = s.div_euclid(86_400);
    let rem = s.rem_euclid(86_400);
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    // Howard Hinnant civil_from_days algorithm
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z")
}

pub fn is_safe_profile_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ConfigBoxSyncBundle {
    pub schema_version: u32,
    pub exported_at: String,
    pub source_platform: String,
    pub source_device: String,
    pub active_profile_id: String,
    pub profiles: Vec<SplitProfile>,
    pub active_output_id: String,
    pub workspace: Option<WorkspaceData>,
}

impl Default for ConfigBoxSyncBundle {
    fn default() -> Self {
        Self {
            schema_version: 2,
            exported_at: now_rfc3339_utc(),
            source_platform: current_sync_platform().to_string(),
            source_device: String::new(),
            active_profile_id: String::new(),
            profiles: Vec::new(),
            active_output_id: String::new(),
            workspace: None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncBundleSummary {
    pub profile_count: usize,
    pub profile_names: Vec<String>,
    pub exported_at: String,
    pub source_device: String,
    pub bundle_schema_version: u32,
    pub node_count: usize,
    pub template_count: usize,
    pub output_count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncRelayStatus {
    pub mode: String,
    pub has_custom: bool,
    pub official_unlocked: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncPingInfo {
    pub ok: bool,
    pub latency_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncPairedDevice {
    pub device_id: String,
    pub label: String,
    pub platform: String,
    pub paired_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncOverview {
    pub relay: SyncRelayStatus,
    pub local_device_id: String,
    pub local_device_label: String,
    pub paired_devices: Vec<SyncPairedDevice>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncInboxItem {
    pub item_id: String,
    pub msg_id: String,
    pub sender_device_id: String,
    pub sender_label: String,
    pub sender_platform: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub total_bytes: i64,
    pub profile_count: usize,
    pub profile_names: Vec<String>,
    pub exported_at: String,
    pub bundle_schema_version: u32,
    pub node_count: usize,
    pub template_count: usize,
    pub output_count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncReceivePreview {
    pub preview_id: String,
    pub source_device: String,
    pub source_platform: String,
    pub exported_at: String,
    pub profile_count: usize,
    pub profile_names: Vec<String>,
    pub bundle_schema_version: u32,
    pub node_count: usize,
    pub template_count: usize,
    pub output_count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncFlowSession {
    pub session_id: String,
    pub purpose: String,
    pub role: String,
    pub mode: i32,
    pub state: String,
    pub pair_uri: Option<String>,
    pub room_code: Option<String>,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncFlowStatus {
    pub session_id: String,
    pub purpose: String,
    pub role: String,
    pub mode: i32,
    pub state: String,
    pub pair_uri: Option<String>,
    pub room_code: Option<String>,
    pub expires_at: Option<String>,
    pub sas: Option<String>,
    pub sas_attempts_remaining: Option<i32>,
    pub bytes_done: Option<i64>,
    pub bytes_total: Option<i64>,
    pub message: Option<String>,
    pub paired_device: Option<SyncPairedDevice>,
    pub preview: Option<SyncReceivePreview>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncDirectSendResult {
    pub status: String,
    pub msg_id: Option<String>,
    pub session_id: Option<String>,
    pub pair_uri: Option<String>,
    pub room_code: Option<String>,
    pub expires_at: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncImportSummary {
    pub mode: String,
    pub profiles_added: usize,
    pub profiles_updated: usize,
    pub total_profiles: usize,
    pub nodes_added: usize,
    pub nodes_updated: usize,
    pub templates_added: usize,
    pub templates_updated: usize,
    pub outputs_added: usize,
    pub outputs_updated: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncApplyResponse {
    pub summary: SyncImportSummary,
    pub snapshot: WorkspaceSnapshot,
}

pub fn sanitize_incoming_profiles(profiles: Vec<SplitProfile>) -> Vec<SplitProfile> {
    let mut seen_ids = HashSet::new();
    let mut out = Vec::with_capacity(profiles.len());
    for mut p in profiles {
        let candidate = p.meta.id.trim().to_string();
        if !is_safe_profile_id(&candidate) || seen_ids.contains(&candidate) {
            let mut next = new_short_id();
            while seen_ids.contains(&next) {
                next = new_short_id();
            }
            p.meta.id = next;
        } else {
            p.meta.id = candidate;
        }
        if p.meta.name.trim().is_empty() {
            p.meta.name = "同步配置".to_string();
        }
        seen_ids.insert(p.meta.id.clone());
        out.push(p);
    }
    out
}

pub fn sanitize_incoming_workspace(mut ws: WorkspaceData) -> WorkspaceData {
    ws.schema_version = 2;
    let mut seen_tpl_ids = HashSet::new();
    for tpl in &mut ws.templates {
        let candidate = tpl.id.trim().to_string();
        if !is_safe_profile_id(&candidate) || !seen_tpl_ids.insert(candidate.clone()) {
            let mut next = new_short_id();
            while !seen_tpl_ids.insert(next.clone()) {
                next = new_short_id();
            }
            tpl.id = next;
        } else {
            tpl.id = candidate;
        }
        if tpl.name.trim().is_empty() {
            tpl.name = "同步模板".to_string();
        }
    }

    let mut seen_out_ids = HashSet::new();
    for out in &mut ws.outputs {
        let candidate = out.id.trim().to_string();
        if !is_safe_profile_id(&candidate) || !seen_out_ids.insert(candidate.clone()) {
            let mut next = new_short_id();
            while !seen_out_ids.insert(next.clone()) {
                next = new_short_id();
            }
            out.id = next;
        } else {
            out.id = candidate;
        }
        if out.name.trim().is_empty() {
            out.name = "同步订阅".to_string();
        }
    }

    let mut seen_sub_ids = HashSet::new();
    for sub in &mut ws.external_subscriptions {
        let candidate = sub.id.trim().to_string();
        if !is_safe_profile_id(&candidate) || !seen_sub_ids.insert(candidate.clone()) {
            let mut next = new_short_id();
            while !seen_sub_ids.insert(next.clone()) {
                next = new_short_id();
            }
            sub.id = next;
        } else {
            sub.id = candidate;
        }
    }

    ws.nodes = crate::engine::deduplicate_nodes(&ws.nodes);
    ws
}

pub fn decode_sync_bundle(bundle_json: &str) -> Result<ConfigBoxSyncBundle, String> {
    let bundle: ConfigBoxSyncBundle = serde_json::from_str(bundle_json)
        .map_err(|e| format!("解析同步数据失败: {e}"))?;
    if bundle.schema_version < 1 || bundle.schema_version > 2 {
        return Err("同步数据版本不兼容，请升级双端".to_string());
    }
    if bundle.schema_version == 2 {
        if let Some(ref ws) = bundle.workspace {
            if ws.nodes.is_empty()
                && ws.templates.is_empty()
                && ws.outputs.is_empty()
                && bundle.profiles.is_empty()
            {
                return Err("同步配置内容为空".to_string());
            }
        } else if bundle.profiles.is_empty() {
            return Err("同步配置内容为空".to_string());
        }
    } else if bundle.profiles.is_empty() {
        return Err("同步配置内容为空".to_string());
    }
    Ok(bundle)
}

type PendingMap = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

struct SyncDaemonProcess {
    child: Child,
    stdin: ChildStdin,
    pending: PendingMap,
}

pub struct SyncController {
    proc: AsyncMutex<Option<SyncDaemonProcess>>,
    next_id: AtomicU64,
    event_cb: Option<SyncEventCallback>,
}

impl Default for SyncController {
    fn default() -> Self {
        Self::new()
    }
}

impl SyncController {
    pub fn new() -> Self {
        Self {
            proc: AsyncMutex::new(None),
            next_id: AtomicU64::new(1),
            event_cb: None,
        }
    }

    pub fn with_event_callback(cb: SyncEventCallback) -> Self {
        Self {
            proc: AsyncMutex::new(None),
            next_id: AtomicU64::new(1),
            event_cb: Some(cb),
        }
    }

    pub fn shutdown_blocking(&self) {
        if let Ok(mut guard) = self.proc.try_lock() {
            if let Some(mut p) = guard.take() {
                drop(p.stdin);
                let _ = p.child.start_kill();
            }
        }
    }

    async fn spawn_daemon(
        data_root: &Path,
        event_cb: Option<SyncEventCallback>,
    ) -> Result<SyncDaemonProcess, String> {
        let root_buf: PathBuf = data_root.to_path_buf();
        let bin_opt = tokio::task::spawn_blocking(move || {
            speedtest::ensure_helper_binary(&root_buf)
        })
        .await
        .map_err(|e| format!("加载同步组件失败: {e}"))??;

        let bin_path = bin_opt.ok_or_else(|| "同步核心未就绪".to_string())?;
        let sync_dir = data_root.join("sync");
        std::fs::create_dir_all(&sync_dir)
            .map_err(|e| format!("创建同步目录失败: {e}"))?;

        let mut std_cmd = std::process::Command::new(&bin_path);
        std_cmd
            .arg("--sync-daemon")
            .arg("--sync-dir")
            .arg(&sync_dir);

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            std_cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut cmd = tokio::process::Command::from(std_cmd);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动同步组件失败: {e}"))?;

        if let Some(mut stderr) = child.stderr.take() {
            tokio::spawn(async move {
                let mut buf = [0u8; 1024];
                while let Ok(n) = stderr.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                }
            });
        }

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "同步组件输入通道不可用".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "同步组件输出通道不可用".to_string())?;

        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let pending_reader = pending.clone();

        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                if let Some(ev_name) = val.get("event").and_then(|v| v.as_str()) {
                    if let Some(ref cb) = event_cb {
                        let data = val.get("data").cloned().unwrap_or(Value::Null);
                        cb(ev_name, data);
                    }
                    continue;
                }
                if let Some(id) = val.get("id").and_then(|v| v.as_u64()) {
                    let tx_opt = pending_reader
                        .lock()
                        .ok()
                        .and_then(|mut map| map.remove(&id));
                    if let Some(tx) = tx_opt {
                        let ok = val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
                        if ok {
                            let res = val.get("result").cloned().unwrap_or(Value::Null);
                            let _ = tx.send(Ok(res));
                        } else {
                            let err_msg = val
                                .get("error")
                                .and_then(|v| v.as_str())
                                .unwrap_or("同步失败")
                                .to_string();
                            let _ = tx.send(Err(err_msg));
                        }
                    }
                }
            }
            if let Ok(mut map) = pending_reader.lock() {
                for (_, tx) in map.drain() {
                    let _ = tx.send(Err("同步连接已断开".to_string()));
                }
            }
        });

        Ok(SyncDaemonProcess {
            child,
            stdin,
            pending,
        })
    }

    pub async fn call_rpc<T: DeserializeOwned>(
        &self,
        data_root: &Path,
        method: &str,
        params: Value,
        timeout_secs: u64,
    ) -> Result<T, String> {
        let req_id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();

        let payload = serde_json::json!({
            "id": req_id,
            "method": method,
            "params": params,
        });
        let mut line = serde_json::to_vec(&payload)
            .map_err(|e| format!("序列化同步请求失败: {e}"))?;
        line.push(b'\n');

        {
            let mut guard = self.proc.lock().await;
            let needs_respawn = match guard.as_mut() {
                Some(p) => matches!(p.child.try_wait(), Ok(Some(_)) | Err(_)),
                None => true,
            };
            if needs_respawn {
                *guard = Some(Self::spawn_daemon(data_root, self.event_cb.clone()).await?);
            }
            let proc = guard.as_mut().expect("daemon initialized");
            if let Ok(mut map) = proc.pending.lock() {
                map.insert(req_id, tx);
            }
            if let Err(e) = proc.stdin.write_all(&line).await {
                if let Ok(mut map) = proc.pending.lock() {
                    map.remove(&req_id);
                }
                *guard = None;
                return Err(format!("发送同步指令失败: {e}"));
            }
            let _ = proc.stdin.flush().await;
        }

        let res_val = match tokio::time::timeout(Duration::from_secs(timeout_secs), rx).await {
            Ok(Ok(res)) => res?,
            Ok(Err(_)) => return Err("同步组件响应中断".to_string()),
            Err(_) => return Err("同步请求超时".to_string()),
        };

        serde_json::from_value::<T>(res_val)
            .map_err(|e| format!("解析同步响应失败: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine;

    #[test]
    fn test_rfc3339_formatting_and_bundle_roundtrip() {
        assert_eq!(unix_secs_to_rfc3339(0), "1970-01-01T00:00:00Z");
        assert_eq!(unix_secs_to_rfc3339(1_733_616_000), "2024-12-08T00:00:00Z");

        let p = engine::create_blank_profile("测试同步配置", true);
        let bundle = ConfigBoxSyncBundle {
            schema_version: 1,
            exported_at: "2026-12-08T05:00:00Z".to_string(),
            source_platform: "android".to_string(),
            source_device: "Pixel 9".to_string(),
            active_profile_id: p.meta.id.clone(),
            profiles: vec![p.clone()],
            active_output_id: String::new(),
            workspace: None,
        };
        let raw = serde_json::to_string(&bundle).unwrap();
        let decoded = decode_sync_bundle(&raw).unwrap();
        assert_eq!(decoded.profiles.len(), 1);
        assert_eq!(decoded.profiles[0].meta.name, "测试同步配置");
        assert_eq!(decoded.source_platform, "android");

        let ws = engine::default_workspace_data();
        let v2_bundle = ConfigBoxSyncBundle {
            schema_version: 2,
            exported_at: "2026-12-13T05:00:00Z".to_string(),
            source_platform: "windows".to_string(),
            source_device: "Desktop".to_string(),
            active_profile_id: String::new(),
            profiles: Vec::new(),
            active_output_id: ws.outputs[0].id.clone(),
            workspace: Some(ws),
        };
        let raw_v2 = serde_json::to_string(&v2_bundle).unwrap();
        let decoded_v2 = decode_sync_bundle(&raw_v2).unwrap();
        assert_eq!(decoded_v2.schema_version, 2);
        assert!(decoded_v2.workspace.is_some());
    }

    #[test]
    fn test_sanitize_incoming_profiles_rejects_unsafe_or_duplicate_ids() {
        let mut p1 = engine::create_blank_profile("A", false);
        p1.meta.id = "../bad".to_string();
        let mut p2 = engine::create_blank_profile("B", false);
        p2.meta.id = "fixed01".to_string();
        let mut p3 = engine::create_blank_profile("C", false);
        p3.meta.id = "fixed01".to_string();
        p3.meta.name = "   ".to_string();

        let clean = sanitize_incoming_profiles(vec![p1, p2, p3]);
        assert_eq!(clean.len(), 3);
        assert!(is_safe_profile_id(&clean[0].meta.id));
        assert_eq!(clean[1].meta.id, "fixed01");
        assert_ne!(clean[2].meta.id, "fixed01");
        assert_eq!(clean[2].meta.name, "同步配置");
    }
}
