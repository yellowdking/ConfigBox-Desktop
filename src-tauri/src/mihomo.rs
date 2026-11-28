use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MihomoControllerInfo {
    pub api_url: String,
    pub secret: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub reachable: bool,
}

#[derive(Debug, Deserialize)]
struct DelayResponse {
    #[serde(default)]
    delay: Option<u64>,
    #[serde(default)]
    message: Option<String>,
}

fn mihomo_http_client(timeout_ms: u64) -> Result<Client, String> {
    Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(timeout_ms))
        .connect_timeout(Duration::from_millis(timeout_ms.min(2000)))
        .build()
        .map_err(|e| format!("Mihomo HTTP 客户端创建失败: {e}"))
}

pub fn normalize_api_base(api_url: &str) -> String {
    let trimmed = api_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.starts_with(':') {
        format!("http://127.0.0.1{trimmed}")
    } else if trimmed.starts_with("0.0.0.0:") {
        format!("http://127.0.0.1:{}", &trimmed["0.0.0.0:".len()..])
    } else {
        format!("http://{trimmed}")
    }
}

fn normalize_controller_addr(raw: &str) -> Option<String> {
    let s = raw.trim().trim_matches('"').trim_matches('\'');
    if s.is_empty() {
        return None;
    }
    let without_scheme = s
        .strip_prefix("http://")
        .or_else(|| s.strip_prefix("https://"))
        .unwrap_or(s)
        .trim_end_matches('/');
    if without_scheme.starts_with(':') {
        Some(format!("127.0.0.1{without_scheme}"))
    } else if let Some(port) = without_scheme.strip_prefix("0.0.0.0:") {
        Some(format!("127.0.0.1:{port}"))
    } else if let Some(port) = without_scheme.strip_prefix("[::]:") {
        Some(format!("127.0.0.1:{port}"))
    } else {
        Some(without_scheme.to_string())
    }
}

fn extract_controller_from_yaml(path: &Path) -> Option<(String, String)> {
    let text = fs::read_to_string(path).ok()?;
    let val: serde_yaml_ng::Value = serde_yaml_ng::from_str(&text).ok()?;
    let map = val.as_mapping()?;

    let get_str = |keys: &[&str]| -> Option<String> {
        for k in keys {
            if let Some(v) = map.get(serde_yaml_ng::Value::String((*k).to_string())) {
                match v {
                    serde_yaml_ng::Value::String(s) if !s.trim().is_empty() => {
                        return Some(s.trim().to_string())
                    }
                    serde_yaml_ng::Value::Number(n) => return Some(n.to_string()),
                    _ => {}
                }
            }
        }
        None
    };

    let raw_ctrl = get_str(&[
        "external-controller",
        "clash_core_external_controller",
        "verge_mixed_controller",
        "controller",
    ])?;
    let addr = normalize_controller_addr(&raw_ctrl)?;
    let secret = get_str(&["secret", "clash_core_secret"]).unwrap_or_default();
    Some((addr, secret))
}

fn candidate_config_files() -> Vec<(String, PathBuf)> {
    let mut paths = Vec::new();

    if let Some(roaming) = dirs::data_dir() {
        // Clash Verge Rev
        let verge_dir = roaming.join("io.github.clash-verge-rev.clash-verge-rev");
        paths.push(("Clash Verge Rev".into(), verge_dir.join("clash-verge.yaml")));
        paths.push(("Clash Verge Rev".into(), verge_dir.join("config.yaml")));
        paths.push(("Clash Verge Rev".into(), verge_dir.join("verge.yaml")));

        // Mihomo Party
        let party_dir = roaming.join("mihomo-party");
        paths.push(("Mihomo Party".into(), party_dir.join("work").join("config.yaml")));
        paths.push(("Mihomo Party".into(), party_dir.join("config.yaml")));

        // FlClash
        let flclash_dir = roaming.join("com.follow.clash");
        paths.push(("FlClash".into(), flclash_dir.join("config.yaml")));
        paths.push(("FlClash".into(), roaming.join("FlClash").join("config.yaml")));

        // Clash Nyanpasu
        let nyan_dir = roaming.join("clash-nyanpasu");
        paths.push(("Clash Nyanpasu".into(), nyan_dir.join("clash-config.yaml")));
        paths.push(("Clash Nyanpasu".into(), nyan_dir.join("config.yaml")));
    }

    if let Some(home) = dirs::home_dir() {
        paths.push((
            "Mihomo".into(),
            home.join(".config").join("mihomo").join("config.yaml"),
        ));
        paths.push((
            "Clash Meta".into(),
            home.join(".config").join("clash.meta").join("config.yaml"),
        ));
        paths.push((
            "Clash Verge".into(),
            home.join(".config").join("clash-verge").join("config.yaml"),
        ));
        paths.push((
            "Mihomo Party".into(),
            home.join("Library")
                .join("Application Support")
                .join("mihomo-party")
                .join("work")
                .join("config.yaml"),
        ));
    }

    paths
}

pub async fn probe_mihomo_reachable(api_url: &str, secret: &str) -> bool {
    let base = normalize_api_base(api_url);
    if base.is_empty() {
        return false;
    }
    let Ok(client) = mihomo_http_client(700) else {
        return false;
    };
    let mut req = client.get(format!("{base}/version"));
    if !secret.trim().is_empty() {
        req = req.bearer_auth(secret.trim());
    }
    match req.send().await {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

/// Read-only scans common desktop Clash/Mihomo client config paths and probes local ports
/// (`127.0.0.1:9097`, `127.0.0.1:9090`, `127.0.0.1:9099`) for active `external-controller` & `secret`.
pub async fn detect_mihomo_controller() -> Option<MihomoControllerInfo> {
    let mut first_configured: Option<MihomoControllerInfo> = None;

    for (source, path) in candidate_config_files() {
        if !path.is_file() {
            continue;
        }
        if let Some((api_url, secret)) = extract_controller_from_yaml(&path) {
            let reachable = probe_mihomo_reachable(&api_url, &secret).await;
            let info = MihomoControllerInfo {
                api_url,
                secret,
                source,
                reachable,
            };
            if reachable {
                return Some(info);
            }
            if first_configured.is_none() {
                first_configured = Some(info);
            }
        }
    }

    for port in [9097u16, 9090, 9099] {
        let addr = format!("127.0.0.1:{port}");
        if probe_mihomo_reachable(&addr, "").await {
            return Some(MihomoControllerInfo {
                api_url: addr,
                secret: String::new(),
                source: format!("Port {port}"),
                reachable: true,
            });
        }
    }

    first_configured
}

/// Pushes compiled YAML to Mihomo (`PUT /configs?force=true` with `{"payload": ...}`,
/// fallback `{"path": ...}`) and returns elapsed milliseconds.
pub async fn reload_mihomo(
    api_url: &str,
    secret: &str,
    yaml_content: &str,
    runtime_yaml_path: &Path,
) -> Result<u64, String> {
    let base = normalize_api_base(api_url);
    if base.is_empty() {
        return Err("未配置 Mihomo API 地址".to_string());
    }

    if let Some(parent) = runtime_yaml_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(runtime_yaml_path, yaml_content.as_bytes())
        .map_err(|e| format!("写入运行配置缓存失败: {e}"))?;

    let client = mihomo_http_client(5000)?;
    let endpoint = format!("{base}/configs?force=true");
    let start = Instant::now();

    let mut req = client
        .put(&endpoint)
        .json(&json!({ "payload": yaml_content }));
    if !secret.trim().is_empty() {
        req = req.bearer_auth(secret.trim());
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("连接 Mihomo API 失败 ({base}): {e}"))?;

    if resp.status().is_success() {
        return Ok((start.elapsed().as_millis() as u64).max(1));
    }

    // Fallback to {"path": runtime_yaml_path} for older Clash/Mihomo builds
    let path_str = runtime_yaml_path.to_string_lossy().to_string();
    let mut fallback_req = client.put(&endpoint).json(&json!({ "path": path_str }));
    if !secret.trim().is_empty() {
        fallback_req = fallback_req.bearer_auth(secret.trim());
    }

    let fallback_resp = fallback_req
        .send()
        .await
        .map_err(|e| format!("Mihomo 热重载请求失败: {e}"))?;

    if fallback_resp.status().is_success() {
        Ok((start.elapsed().as_millis() as u64).max(1))
    } else {
        let status = fallback_resp.status().as_u16();
        let err_body = fallback_resp.text().await.unwrap_or_default();
        Err(format!("Mihomo 热重载返回 HTTP {status}: {err_body}"))
    }
}

/// Tests real 2-hop / QUIC HTTP 204 delay through the running Mihomo core.
pub async fn test_mihomo_delay(
    api_url: &str,
    secret: &str,
    proxy_name: &str,
) -> Result<u64, String> {
    let base = normalize_api_base(api_url);
    if base.is_empty() {
        return Err("Mihomo API 未配置".to_string());
    }

    let encoded_name = utf8_percent_encode(proxy_name, NON_ALPHANUMERIC).to_string();
    let endpoint = format!(
        "{base}/proxies/{encoded_name}/delay?url=https://www.gstatic.com/generate_204&timeout=5000"
    );

    let client = mihomo_http_client(6000)?;
    let mut req = client.get(&endpoint);
    if !secret.trim().is_empty() {
        req = req.bearer_auth(secret.trim());
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("延迟请求失败: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }

    let body: DelayResponse = resp
        .json()
        .await
        .map_err(|e| format!("延迟响应解析失败: {e}"))?;

    match body.delay {
        Some(ms) if ms > 0 => Ok(ms),
        _ => Err(body.message.unwrap_or_else(|| "超时".to_string())),
    }
}
