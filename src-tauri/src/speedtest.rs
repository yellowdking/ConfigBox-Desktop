use crate::models::{ProxyGroupEntry, ProxyNode};
use crate::network;
use crate::storage;
use crate::yaml_codec;
use serde::de::{self, Deserializer, Visitor};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{watch, Semaphore};
use tokio::task::JoinSet;
use uuid::Uuid;

pub const DEFAULT_LATENCY_URL: &str = "https://cp.cloudflare.com/generate_204";
pub const DEFAULT_DOWNLOAD_URL: &str = "https://speed.cloudflare.com/__down?bytes=50000000";

static EMBEDDED_SPEEDTEST_GZ: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/cb-speedtest.gz"));

static EXTRACT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static EXTRACTED_SIZES: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();

#[cfg(target_os = "windows")]
const HELPER_BIN_EXT: &str = ".exe";
#[cfg(not(target_os = "windows"))]
const HELPER_BIN_EXT: &str = "";

fn extract_mutex() -> &'static Mutex<()> {
    EXTRACT_LOCK.get_or_init(|| Mutex::new(()))
}

fn extracted_sizes() -> &'static Mutex<HashMap<String, u64>> {
    EXTRACTED_SIZES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn default_mode() -> String {
    "latency".to_string()
}

fn default_phase_done() -> String {
    "done".to_string()
}

fn deserialize_opt_u64_lenient<'de, D>(deserializer: D) -> Result<Option<u64>, D::Error>
where
    D: Deserializer<'de>,
{
    struct OptU64Visitor;

    impl<'de> Visitor<'de> for OptU64Visitor {
        type Value = Option<u64>;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("null or non-negative number")
        }

        fn visit_none<E>(self) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            Ok(None)
        }

        fn visit_unit<E>(self) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            Ok(None)
        }

        fn visit_some<D2>(self, deserializer: D2) -> Result<Self::Value, D2::Error>
        where
            D2: Deserializer<'de>,
        {
            deserializer.deserialize_any(OptU64Visitor)
        }

        fn visit_u64<E>(self, value: u64) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            Ok(Some(value))
        }

        fn visit_i64<E>(self, value: i64) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            if value >= 0 {
                Ok(Some(value as u64))
            } else {
                Ok(None)
            }
        }

        fn visit_f64<E>(self, value: f64) -> Result<Self::Value, E>
        where
            E: de::Error,
        {
            if value.is_finite() && value >= 0.0 {
                Ok(Some(value.round() as u64))
            } else {
                Ok(None)
            }
        }
    }

    deserializer.deserialize_any(OptU64Visitor)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedtestRequest {
    #[serde(default)]
    pub request_id: String,
    #[serde(default = "default_mode")]
    pub mode: String, // "latency" | "full" | "tcping"
    #[serde(default)]
    pub nodes: Vec<ProxyNode>,
    #[serde(default)]
    pub context_proxies: Vec<ProxyNode>,
    #[serde(default)]
    pub context_groups: Vec<ProxyGroupEntry>,
    #[serde(default)]
    pub latency_url: Option<String>,
    #[serde(default)]
    pub download_url: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    #[serde(default)]
    pub threads: Option<u32>,
    #[serde(default)]
    pub concurrency: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedtestProgressEvent {
    #[serde(default)]
    pub request_id: String,
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default = "default_phase_done")]
    pub phase: String, // "latency" | "speed" | "done"
    #[serde(default)]
    pub done: bool,
    #[serde(default, deserialize_with = "deserialize_opt_u64_lenient")]
    pub latency_ms: Option<u64>,
    #[serde(default, rename = "speedMBps", alias = "speedMbps")]
    pub speed_mbps_bytes: Option<f64>,
    #[serde(default)]
    pub down_mbps: Option<f64>,
    #[serde(default)]
    pub egress_ip: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedtestNodeResult {
    #[serde(default)]
    pub testing: bool,
    #[serde(default = "default_phase_done")]
    pub phase: String,
    #[serde(default, deserialize_with = "deserialize_opt_u64_lenient")]
    pub latency_ms: Option<u64>,
    #[serde(default, rename = "speedMBps", alias = "speedMbps")]
    pub speed_mbps_bytes: Option<f64>,
    #[serde(default)]
    pub down_mbps: Option<f64>,
    #[serde(default)]
    pub egress_ip: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

impl SpeedtestNodeResult {
    pub fn from_event(ev: &SpeedtestProgressEvent) -> Self {
        Self {
            testing: !ev.done,
            phase: ev.phase.clone(),
            latency_ms: ev.latency_ms,
            speed_mbps_bytes: ev.speed_mbps_bytes,
            down_mbps: ev.down_mbps,
            egress_ip: ev.egress_ip.clone(),
            error: ev.error.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GoTargetNode {
    id: String,
    name: String,
    raw_yaml: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GoContextGroup {
    name: String,
    proxies: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GoSpeedtestStdinRequest {
    request_id: String,
    mode: String,
    targets: Vec<GoTargetNode>,
    context_proxies: Vec<String>,
    context_groups: Vec<GoContextGroup>,
    latency_url: String,
    download_url: String,
    timeout_ms: u64,
    duration_ms: u64,
    threads: u32,
    concurrency: u32,
    include_egress_ip: bool,
}

pub fn helper_fingerprint_hex(bytes: &[u8]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let folded = (h ^ (h >> 32)) as u32;
    format!("{folded:08x}")
}

pub fn helper_binary_filename(gz_bytes: &[u8]) -> String {
    format!(
        "cb-speedtest-{}{HELPER_BIN_EXT}",
        helper_fingerprint_hex(gz_bytes)
    )
}

pub fn decompress_gzip_bytes(gz_bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut decoder = flate2::read::GzDecoder::new(gz_bytes);
    let mut raw = Vec::new();
    decoder
        .read_to_end(&mut raw)
        .map_err(|e| format!("解压测速组件失败: {e}"))?;
    if raw.is_empty() {
        return Err("解压测速组件结果为空".to_string());
    }
    Ok(raw)
}

fn ensure_executable_permissions(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(path) {
            let mut perms = meta.permissions();
            if perms.mode() & 0o111 == 0 {
                perms.set_mode(0o755);
                let _ = fs::set_permissions(path, perms);
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

pub fn gzip_expected_isize(gz_bytes: &[u8]) -> Option<u64> {
    if gz_bytes.len() < 18 {
        return None;
    }
    let len = gz_bytes.len();
    let isize_u32 = u32::from_le_bytes([
        gz_bytes[len - 4],
        gz_bytes[len - 3],
        gz_bytes[len - 2],
        gz_bytes[len - 1],
    ]);
    if isize_u32 == 0 {
        None
    } else {
        Some(u64::from(isize_u32))
    }
}

fn is_valid_extracted_helper(target_path: &Path, file_name: &str, gz_bytes: &[u8]) -> bool {
    let Ok(meta) = fs::metadata(target_path) else {
        return false;
    };
    if !meta.is_file() || meta.len() == 0 {
        return false;
    }
    let expected = extracted_sizes()
        .lock()
        .ok()
        .and_then(|g| g.get(file_name).copied())
        .or_else(|| gzip_expected_isize(gz_bytes));
    match expected {
        Some(exp) => meta.len() == exp,
        None => true,
    }
}

pub fn cleanup_stale_helpers_for_gz(data_root: &Path, gz_bytes: &[u8]) {
    let runtime_dir = data_root.join("runtime");
    let keep_name = if gz_bytes.is_empty() {
        None
    } else {
        Some(helper_binary_filename(gz_bytes))
    };
    if let Ok(entries) = fs::read_dir(&runtime_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("cb-speedtest-") && keep_name.as_ref() != Some(&name) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

pub fn cleanup_stale_helpers(data_root: &Path) {
    cleanup_stale_helpers_for_gz(data_root, EMBEDDED_SPEEDTEST_GZ);
}

pub fn extract_or_reuse_helper_from_gz(
    data_root: &Path,
    gz_bytes: &[u8],
) -> Result<Option<PathBuf>, String> {
    let runtime_dir = data_root.join("runtime");
    fs::create_dir_all(&runtime_dir).map_err(|e| format!("创建运行目录失败: {e}"))?;

    if gz_bytes.is_empty() {
        let manual_bin = runtime_dir.join(format!("cb-speedtest{HELPER_BIN_EXT}"));
        let exists = fs::metadata(&manual_bin)
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false);
        if exists {
            ensure_executable_permissions(&manual_bin);
            return Ok(Some(manual_bin));
        }
        return Ok(None);
    }

    let file_name = helper_binary_filename(gz_bytes);
    let target_path = runtime_dir.join(&file_name);

    // 0ms fast-path when matching fingerprinted helper with exact expected byte size already exists on disk
    if is_valid_extracted_helper(&target_path, &file_name, gz_bytes) {
        ensure_executable_permissions(&target_path);
        return Ok(Some(target_path));
    }

    let _guard = extract_mutex()
        .lock()
        .map_err(|_| "测速组件解压锁异常".to_string())?;

    if is_valid_extracted_helper(&target_path, &file_name, gz_bytes) {
        ensure_executable_permissions(&target_path);
        return Ok(Some(target_path));
    }

    // Best-effort cleanup of stale fingerprinted binaries in runtime/
    cleanup_stale_helpers_for_gz(data_root, gz_bytes);

    let raw_bin = decompress_gzip_bytes(gz_bytes)?;
    let raw_len = raw_bin.len() as u64;
    storage::write_bytes_atomic(&target_path, &raw_bin)?;
    ensure_executable_permissions(&target_path);
    if let Ok(mut guard) = extracted_sizes().lock() {
        guard.insert(file_name, raw_len);
    }

    Ok(Some(target_path))
}

pub fn ensure_helper_binary(data_root: &Path) -> Result<Option<PathBuf>, String> {
    extract_or_reuse_helper_from_gz(data_root, EMBEDDED_SPEEDTEST_GZ)
}

pub fn effective_node_raw_yaml(node: &ProxyNode) -> String {
    let mut map = yaml_codec::parse_map(&node.raw_yaml).unwrap_or_default();
    let clean_name = node.name.trim();
    if !clean_name.is_empty() {
        map.insert(
            "name".to_string(),
            serde_yaml_ng::Value::String(clean_name.to_string()),
        );
    }
    let clean_type = node.proxy_type.trim();
    if !clean_type.is_empty() {
        map.insert(
            "type".to_string(),
            serde_yaml_ng::Value::String(clean_type.to_string()),
        );
    }
    let clean_server = node.server.trim();
    if !clean_server.is_empty() {
        map.insert(
            "server".to_string(),
            serde_yaml_ng::Value::String(clean_server.to_string()),
        );
    }
    if node.port > 0 {
        map.insert(
            "port".to_string(),
            serde_yaml_ng::Value::Number(serde_yaml_ng::Number::from(node.port)),
        );
    }
    map.insert("udp".to_string(), serde_yaml_ng::Value::Bool(node.udp));

    let valid_dialer = node
        .dialer_proxy
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty() && *d != clean_name);
    if let Some(dp) = valid_dialer {
        map.insert(
            "dialer-proxy".to_string(),
            serde_yaml_ng::Value::String(dp.to_string()),
        );
    } else {
        map.shift_remove("dialer-proxy");
    }

    yaml_codec::dump_map(&map)
}

fn build_go_stdin_request(req: &SpeedtestRequest, request_id: &str) -> GoSpeedtestStdinRequest {
    let mode = if req.mode.trim().eq_ignore_ascii_case("full") {
        "full".to_string()
    } else {
        "latency".to_string()
    };

    let targets: Vec<GoTargetNode> = req
        .nodes
        .iter()
        .map(|n| {
            let eff_id = if n.id.trim().is_empty() {
                n.name.trim().to_string()
            } else {
                n.id.trim().to_string()
            };
            GoTargetNode {
                id: eff_id,
                name: n.name.clone(),
                raw_yaml: effective_node_raw_yaml(n),
            }
        })
        .collect();

    let mut seen_proxy_names = HashSet::new();
    let mut context_proxies = Vec::new();
    for p in req.context_proxies.iter().chain(req.nodes.iter()) {
        let pname = p.name.trim();
        if pname.is_empty() || !seen_proxy_names.insert(pname.to_string()) {
            continue;
        }
        context_proxies.push(effective_node_raw_yaml(p));
    }

    let context_groups: Vec<GoContextGroup> = req
        .context_groups
        .iter()
        .filter(|g| g.enabled && !g.name.trim().is_empty())
        .map(|g| GoContextGroup {
            name: g.name.trim().to_string(),
            proxies: g.proxies.clone(),
        })
        .collect();

    let latency_url = req
        .latency_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_LATENCY_URL)
        .to_string();

    let download_url = req
        .download_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_DOWNLOAD_URL)
        .to_string();

    let timeout_ms = req.timeout_ms.unwrap_or(5000).clamp(1000, 30_000);
    let duration_ms = req.duration_ms.unwrap_or(6000).clamp(1000, 20_000);
    let threads = req.threads.unwrap_or(4).clamp(1, 16);
    let concurrency = req.concurrency.unwrap_or(20).clamp(1, 50);

    GoSpeedtestStdinRequest {
        request_id: request_id.to_string(),
        mode,
        targets,
        context_proxies,
        context_groups,
        latency_url,
        download_url,
        timeout_ms,
        duration_ms,
        threads,
        concurrency,
        include_egress_ip: true,
    }
}

pub struct SpeedtestController {
    active_cancel: Mutex<Option<(u64, watch::Sender<bool>)>>,
    generation: AtomicU64,
}

impl Default for SpeedtestController {
    fn default() -> Self {
        Self::new()
    }
}

impl SpeedtestController {
    pub fn new() -> Self {
        Self {
            active_cancel: Mutex::new(None),
            generation: AtomicU64::new(0),
        }
    }

    pub fn begin_run(&self) -> (u64, watch::Receiver<bool>) {
        let run_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let (tx, rx) = watch::channel(false);
        if let Ok(mut guard) = self.active_cancel.lock() {
            if let Some((_, prev_tx)) = guard.take() {
                let _ = prev_tx.send(true);
            }
            *guard = Some((run_gen, tx));
        }
        (run_gen, rx)
    }

    fn finish_run(&self, run_gen: u64) {
        if let Ok(mut guard) = self.active_cancel.lock() {
            if guard.as_ref().is_some_and(|(g, _)| *g == run_gen) {
                *guard = None;
            }
        }
    }

    pub fn cancel(&self) {
        if let Ok(mut guard) = self.active_cancel.lock() {
            if let Some((_, tx)) = guard.take() {
                let _ = tx.send(true);
            }
        }
    }

    pub async fn run<F>(
        &self,
        data_root: &Path,
        req: SpeedtestRequest,
        on_progress: F,
    ) -> Result<HashMap<String, SpeedtestNodeResult>, String>
    where
        F: Fn(SpeedtestProgressEvent) + Send + Sync + 'static,
    {
        if req.nodes.is_empty() {
            return Ok(HashMap::new());
        }

        let (run_gen, cancel_rx) = self.begin_run();
        let request_id = if req.request_id.trim().is_empty() {
            format!("req_{}", &Uuid::new_v4().simple().to_string()[..8])
        } else {
            req.request_id.trim().to_string()
        };

        let mode_lower = req.mode.trim().to_ascii_lowercase();
        let on_progress_arc: Arc<F> = Arc::new(on_progress);

        let outcome = if mode_lower == "tcping" {
            run_tcping_batch(&req, &request_id, cancel_rx, on_progress_arc).await
        } else {
            let root_owned = data_root.to_path_buf();
            let helper_bin = tokio::task::spawn_blocking(move || ensure_helper_binary(&root_owned))
                .await
                .map_err(|e| format!("解压测速组件任务异常: {e}"))??;
            match helper_bin {
                Some(bin_path) => {
                    run_helper_sidecar(&bin_path, &req, &request_id, cancel_rx, on_progress_arc)
                        .await
                }
                None => run_tcping_batch(&req, &request_id, cancel_rx, on_progress_arc).await,
            }
        };

        self.finish_run(run_gen);
        outcome
    }
}

async fn run_tcping_batch<F>(
    req: &SpeedtestRequest,
    request_id: &str,
    mut cancel_rx: watch::Receiver<bool>,
    on_progress: Arc<F>,
) -> Result<HashMap<String, SpeedtestNodeResult>, String>
where
    F: Fn(SpeedtestProgressEvent) + Send + Sync + 'static,
{
    if *cancel_rx.borrow() {
        return Ok(HashMap::new());
    }

    let timeout_ms = req.timeout_ms.unwrap_or(5000).clamp(300, 30_000);
    let concurrency = req.concurrency.unwrap_or(24).clamp(1, 64) as usize;
    let sem = Arc::new(Semaphore::new(concurrency));
    let mut join_set = JoinSet::new();

    for node in &req.nodes {
        let node_id = if node.id.trim().is_empty() {
            node.name.trim().to_string()
        } else {
            node.id.trim().to_string()
        };
        let node_name = node.name.clone();
        let server = node.server.clone();
        let port = node.port;
        let req_id = request_id.to_string();
        let sem_c = sem.clone();
        let mut task_cancel = cancel_rx.clone();
        let progress_cb = on_progress.clone();

        join_set.spawn(async move {
            let permit = tokio::select! {
                biased;
                _ = task_cancel.changed() => return None,
                p = sem_c.acquire_owned() => p.ok()?,
            };
            let _guard = permit;
            if *task_cancel.borrow() {
                return None;
            }

            progress_cb(SpeedtestProgressEvent {
                request_id: req_id.clone(),
                id: node_id.clone(),
                name: node_name.clone(),
                phase: "latency".to_string(),
                done: false,
                latency_ms: None,
                speed_mbps_bytes: None,
                down_mbps: None,
                egress_ip: None,
                error: None,
            });

            let probe = tokio::select! {
                biased;
                _ = task_cancel.changed() => return None,
                res = network::test_tcp_latency(&server, port, timeout_ms, network::DEFAULT_DOH_URL) => res,
            };

            if *task_cancel.borrow() {
                return None;
            }

            let done_ev = match probe {
                Some(ms) => SpeedtestProgressEvent {
                    request_id: req_id,
                    id: node_id.clone(),
                    name: node_name,
                    phase: "done".to_string(),
                    done: true,
                    latency_ms: Some(ms),
                    speed_mbps_bytes: None,
                    down_mbps: None,
                    egress_ip: None,
                    error: None,
                },
                None => SpeedtestProgressEvent {
                    request_id: req_id,
                    id: node_id.clone(),
                    name: node_name,
                    phase: "done".to_string(),
                    done: true,
                    latency_ms: None,
                    speed_mbps_bytes: None,
                    down_mbps: None,
                    egress_ip: None,
                    error: Some("超时".to_string()),
                },
            };

            let result = SpeedtestNodeResult::from_event(&done_ev);
            progress_cb(done_ev);
            Some((node_id, result))
        });
    }

    let mut results = HashMap::new();
    loop {
        tokio::select! {
            biased;
            changed = cancel_rx.changed() => {
                if changed.is_err() || *cancel_rx.borrow() {
                    join_set.abort_all();
                    break;
                }
            }
            next = join_set.join_next() => {
                match next {
                    Some(Ok(Some((id, res)))) => {
                        results.insert(id, res);
                    }
                    Some(_) => {}
                    None => break,
                }
            }
        }
    }

    Ok(results)
}

pub async fn run_helper_sidecar<F>(
    bin_path: &Path,
    req: &SpeedtestRequest,
    request_id: &str,
    mut cancel_rx: watch::Receiver<bool>,
    on_progress: Arc<F>,
) -> Result<HashMap<String, SpeedtestNodeResult>, String>
where
    F: Fn(SpeedtestProgressEvent) + Send + Sync + 'static,
{
    if *cancel_rx.borrow() {
        return Ok(HashMap::new());
    }

    let go_req = build_go_stdin_request(req, request_id);
    let mut stdin_bytes =
        serde_json::to_vec(&go_req).map_err(|e| format!("序列化测速请求失败: {e}"))?;
    stdin_bytes.push(b'\n');

    let mut target_names: HashMap<String, String> = HashMap::with_capacity(req.nodes.len());
    let mut ordered_targets: Vec<(String, String)> = Vec::with_capacity(req.nodes.len());
    for t in &go_req.targets {
        target_names.insert(t.id.clone(), t.name.clone());
        ordered_targets.push((t.id.clone(), t.name.clone()));
    }

    let mut std_cmd = std::process::Command::new(bin_path);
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
        .map_err(|e| format!("启动测速核心失败: {e}"))?;

    // Drain stderr asynchronously so mihomo/Go logs never block on a full OS pipe buffer
    let stderr_handle = child.stderr.take().map(|mut stderr| {
        tokio::spawn(async move {
            let mut captured = Vec::with_capacity(512);
            let mut chunk = [0u8; 1024];
            while let Ok(n) = stderr.read(&mut chunk).await {
                if n == 0 {
                    break;
                }
                if captured.len() < 2048 {
                    let remain = 2048 - captured.len();
                    captured.extend_from_slice(&chunk[..n.min(remain)]);
                }
            }
            String::from_utf8_lossy(&captured).trim().to_string()
        })
    });

    if let Some(mut stdin) = child.stdin.take() {
        tokio::spawn(async move {
            let _ = stdin.write_all(&stdin_bytes).await;
            let _ = stdin.shutdown().await;
            drop(stdin);
        });
    }

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取测速核心输出管道".to_string())?;
    let mut lines = BufReader::new(stdout).lines();

    let mut results: HashMap<String, SpeedtestNodeResult> = HashMap::new();
    let mut cancelled = *cancel_rx.borrow();

    while !cancelled {
        tokio::select! {
            biased;
            changed = cancel_rx.changed() => {
                if changed.is_err() || *cancel_rx.borrow() {
                    cancelled = true;
                    break;
                }
            }
            line_res = lines.next_line() => {
                match line_res {
                    Ok(Some(line)) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if let Ok(mut ev) = serde_json::from_str::<SpeedtestProgressEvent>(trimmed) {
                            if ev.request_id.is_empty() {
                                ev.request_id = request_id.to_string();
                            }
                            if ev.name.is_empty() {
                                if let Some(known_name) = target_names.get(&ev.id) {
                                    ev.name = known_name.clone();
                                }
                            }
                            if ev.phase == "done" {
                                ev.done = true;
                            } else if ev.done {
                                ev.phase = "done".to_string();
                            }
                            if ev.done {
                                results.insert(ev.id.clone(), SpeedtestNodeResult::from_event(&ev));
                            }
                            on_progress(ev);
                        }
                    }
                    Ok(None) => break,
                    Err(_) => break,
                }
            }
        }
    }

    if cancelled {
        let _ = child.start_kill();
        drop(child);
        if let Some(h) = stderr_handle {
            h.abort();
        }
        return Ok(results);
    }

    let exit_status = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
    let stderr_msg = if let Some(h) = stderr_handle {
        tokio::time::timeout(Duration::from_millis(300), h)
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or_default()
    } else {
        String::new()
    };

    if results.is_empty() {
        if let Ok(Ok(status)) = exit_status {
            if !status.success() && !stderr_msg.is_empty() {
                return Err(format!("测速核心执行异常: {stderr_msg}"));
            }
        }
    }

    // Ensure every requested node reaches done=true if helper omitted any target
    for (tid, tname) in ordered_targets {
        if !results.contains_key(&tid) {
            let fallback_ev = SpeedtestProgressEvent {
                request_id: request_id.to_string(),
                id: tid.clone(),
                name: tname,
                phase: "done".to_string(),
                done: true,
                latency_ms: None,
                speed_mbps_bytes: None,
                down_mbps: None,
                egress_ip: None,
                error: Some("失败".to_string()),
            };
            results.insert(tid, SpeedtestNodeResult::from_event(&fallback_ev));
            on_progress(fallback_ev);
        }
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::NodeSource;
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::io::Write as _;

    #[test]
    fn test_speed_mbps_casing_and_lenient_json_roundtrip() {
        let go_ndjson = r#"{"requestId":"req_42","id":"n_01","name":"HK 01","phase":"done","done":true,"latencyMs":86.4,"speedMBps":24.5,"downMbps":196.0,"egressIp":"203.0.113.8","error":null}"#;
        let parsed: SpeedtestProgressEvent = serde_json::from_str(go_ndjson).unwrap();
        assert_eq!(parsed.request_id, "req_42");
        assert_eq!(parsed.id, "n_01");
        assert_eq!(parsed.name, "HK 01");
        assert!(parsed.done);
        assert_eq!(parsed.latency_ms, Some(86));
        assert_eq!(parsed.speed_mbps_bytes, Some(24.5));
        assert_eq!(parsed.down_mbps, Some(196.0));
        assert_eq!(parsed.egress_ip.as_deref(), Some("203.0.113.8"));
        assert!(parsed.error.is_none());

        let ev_serialized = serde_json::to_string(&parsed).unwrap();
        assert!(ev_serialized.contains("\"speedMBps\":24.5"));
        assert!(!ev_serialized.contains("\"speedMbps\""));
        assert!(ev_serialized.contains("\"downMbps\":196.0"));
        assert!(ev_serialized.contains("\"latencyMs\":86"));

        let node_res = SpeedtestNodeResult::from_event(&parsed);
        assert!(!node_res.testing);
        let res_serialized = serde_json::to_string(&node_res).unwrap();
        assert!(res_serialized.contains("\"speedMBps\":24.5"));
        assert!(!res_serialized.contains("\"speedMbps\""));
        assert!(res_serialized.contains("\"egressIp\":\"203.0.113.8\""));

        // Verify alias = "speedMbps" also deserializes cleanly
        let alt_json = r#"{"id":"n_02","phase":"speed","done":false,"speedMbps":12.3}"#;
        let alt_ev: SpeedtestProgressEvent = serde_json::from_str(alt_json).unwrap();
        assert_eq!(alt_ev.speed_mbps_bytes, Some(12.3));
    }

    #[test]
    fn test_helper_fingerprint_extraction_reuse_and_cleanup() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cb_speedtest_ext_{}",
            Uuid::new_v4().simple()
        ));

        // 1. Empty stub returns None when no manual binary exists
        assert!(extract_or_reuse_helper_from_gz(&tmp_dir, b"")
            .unwrap()
            .is_none());

        // 2. Compress mock payload v1 and verify atomic extraction + stale file cleanup
        let mut enc1 = GzEncoder::new(Vec::new(), Compression::fast());
        enc1.write_all(b"mock-cb-speedtest-binary-v1").unwrap();
        let gz_v1 = enc1.finish().unwrap();

        let path_v1 = extract_or_reuse_helper_from_gz(&tmp_dir, &gz_v1)
            .unwrap()
            .expect("extracted v1");
        assert!(path_v1.is_file());
        assert_eq!(
            fs::read(&path_v1).unwrap(),
            b"mock-cb-speedtest-binary-v1"
        );

        // Reuse returns identical path
        let path_v1_again = extract_or_reuse_helper_from_gz(&tmp_dir, &gz_v1)
            .unwrap()
            .unwrap();
        assert_eq!(path_v1, path_v1_again);

        // Truncated file on disk is detected by byte-size check and re-extracted cleanly
        fs::write(&path_v1, b"trunc").unwrap();
        let path_v1_repaired = extract_or_reuse_helper_from_gz(&tmp_dir, &gz_v1)
            .unwrap()
            .unwrap();
        assert_eq!(path_v1, path_v1_repaired);
        assert_eq!(
            fs::read(&path_v1_repaired).unwrap(),
            b"mock-cb-speedtest-binary-v1"
        );

        // 3. Upgrade to mock payload v2 removes stale v1 binary
        let mut enc2 = GzEncoder::new(Vec::new(), Compression::fast());
        enc2.write_all(b"mock-cb-speedtest-binary-v2-new").unwrap();
        let gz_v2 = enc2.finish().unwrap();

        let path_v2 = extract_or_reuse_helper_from_gz(&tmp_dir, &gz_v2)
            .unwrap()
            .expect("extracted v2");
        assert_ne!(path_v1, path_v2);
        assert!(path_v2.is_file());
        assert!(!path_v1.exists());

        // Stale sweep helper cleans leftover cb-speedtest-* when empty gz is provided
        let stale_extra = tmp_dir.join("runtime").join("cb-speedtest-deadbeef");
        fs::write(&stale_extra, b"old").unwrap();
        cleanup_stale_helpers_for_gz(&tmp_dir, &gz_v2);
        assert!(!stale_extra.exists());
        assert!(path_v2.exists());

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_speedtest_controller_cancellation_and_stdin_builder() {
        let ctrl = SpeedtestController::new();
        let (gen1, rx1) = ctrl.begin_run();
        assert!(!*rx1.borrow());

        // Starting a second run immediately cancels the first run
        let (gen2, rx2) = ctrl.begin_run();
        assert!(gen2 > gen1);
        assert!(*rx1.borrow());
        assert!(!*rx2.borrow());

        // Finishing stale gen1 does NOT clear active gen2
        ctrl.finish_run(gen1);
        ctrl.cancel();
        assert!(*rx2.borrow());

        // Verify Go stdin payload builder includes dialer-proxy and context groups
        let node = ProxyNode {
            id: "n_exit".to_string(),
            name: "美国落地".to_string(),
            proxy_type: "socks5".to_string(),
            server: "198.51.100.20".to_string(),
            port: 1080,
            udp: true,
            dialer_proxy: Some("🚀 入口组".to_string()),
            source: NodeSource::Custom,
            subscription_id: None,
            origin_profile_id: None,
            origin_profile_name: None,
            original_domain: None,
            raw_yaml: String::new(),
        };
        let entry_node = ProxyNode {
            id: "n_entry".to_string(),
            name: "香港专线".to_string(),
            proxy_type: "trojan".to_string(),
            server: "203.0.113.5".to_string(),
            port: 443,
            udp: true,
            dialer_proxy: None,
            source: NodeSource::Subscription,
            subscription_id: None,
            origin_profile_id: None,
            origin_profile_name: None,
            original_domain: None,
            raw_yaml: "name: 香港专线\ntype: trojan\nserver: 203.0.113.5\nport: 443\npassword: pwd\n"
                .to_string(),
        };
        let group = ProxyGroupEntry {
            id: "g_entry".to_string(),
            name: "🚀 入口组".to_string(),
            group_type: "select".to_string(),
            proxies: vec!["香港专线".to_string()],
            url: None,
            interval: None,
            raw_yaml: String::new(),
            enabled: true,
        };
        let req = SpeedtestRequest {
            request_id: "req_test".to_string(),
            mode: "full".to_string(),
            nodes: vec![node],
            context_proxies: vec![entry_node],
            context_groups: vec![group],
            latency_url: None,
            download_url: None,
            timeout_ms: Some(5000),
            duration_ms: Some(6000),
            threads: Some(8),
            concurrency: Some(20),
        };
        let go_req = build_go_stdin_request(&req, "req_test");
        assert_eq!(go_req.mode, "full");
        assert_eq!(go_req.targets.len(), 1);
        assert!(go_req.targets[0].raw_yaml.contains("dialer-proxy"));
        assert_eq!(go_req.context_proxies.len(), 2);
        assert_eq!(go_req.context_groups.len(), 1);
        assert_eq!(go_req.threads, 8);
        assert!(go_req.include_egress_ip);

        // End-to-end run in tcping mode against rejected Fake-IP (0ms deterministic, no network I/O)
        let tmp_dir = std::env::temp_dir().join(format!(
            "cb_speedtest_run_{}",
            Uuid::new_v4().simple()
        ));
        let fake_node = ProxyNode {
            id: "n_fake".to_string(),
            name: "FakeIP节点".to_string(),
            proxy_type: "ss".to_string(),
            server: "198.18.0.1".to_string(),
            port: 8388,
            udp: true,
            dialer_proxy: None,
            source: NodeSource::Custom,
            subscription_id: None,
            origin_profile_id: None,
            origin_profile_name: None,
            original_domain: None,
            raw_yaml: String::new(),
        };
        let events: Arc<Mutex<Vec<SpeedtestProgressEvent>>> = Arc::new(Mutex::new(Vec::new()));
        let events_clone = events.clone();
        let out_map = ctrl
            .run(
                &tmp_dir,
                SpeedtestRequest {
                    request_id: "req_e2e".to_string(),
                    mode: "tcping".to_string(),
                    nodes: vec![fake_node],
                    context_proxies: Vec::new(),
                    context_groups: Vec::new(),
                    latency_url: None,
                    download_url: None,
                    timeout_ms: Some(500),
                    duration_ms: None,
                    threads: None,
                    concurrency: Some(4),
                },
                move |ev| {
                    events_clone.lock().unwrap().push(ev);
                },
            )
            .await
            .unwrap();

        let res = out_map.get("n_fake").expect("result recorded");
        assert!(!res.testing);
        assert_eq!(res.phase, "done");
        assert!(res.latency_ms.is_none());
        assert_eq!(res.error.as_deref(), Some("超时"));

        let captured = events.lock().unwrap();
        assert_eq!(captured.len(), 2);
        assert_eq!(captured[0].phase, "latency");
        assert!(!captured[0].done);
        assert_eq!(captured[1].phase, "done");
        assert!(captured[1].done);

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
