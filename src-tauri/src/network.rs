use local_ip_address::list_afinet_netifas;
use reqwest::Client;
use serde::Deserialize;
use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::net::TcpStream;
use tokio::sync::Semaphore;

static TCP_SEMAPHORE: OnceLock<Arc<Semaphore>> = OnceLock::new();

fn tcp_semaphore() -> Arc<Semaphore> {
    TCP_SEMAPHORE
        .get_or_init(|| Arc::new(Semaphore::new(32)))
        .clone()
}

#[derive(Debug, Deserialize)]
struct DohResponse {
    #[serde(rename = "Answer", default)]
    answer: Vec<DohAnswer>,
}

#[derive(Debug, Deserialize)]
struct DohAnswer {
    #[serde(rename = "type", default)]
    record_type: u16,
    #[serde(default)]
    data: String,
}

/// Returns true if an IP address is Fake-IP (`198.18.0.0/15`), loopback, unspecified, link-local, or broadcast.
pub fn is_rejected_resolved_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            if v4.is_loopback() || v4.is_unspecified() || v4.is_broadcast() || v4.is_multicast() {
                return true;
            }
            // Hard-reject Clash/Mihomo TUN Fake-IP CIDR 198.18.0.0/15
            if o[0] == 198 && (o[1] == 18 || o[1] == 19) {
                return true;
            }
            // Link-local 169.254.0.0/16
            if o[0] == 169 && o[1] == 254 {
                return true;
            }
            false
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
                return true;
            }
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_rejected_resolved_ip(&IpAddr::V4(mapped));
            }
            let segs = v6.segments();
            // Link-local fe80::/10 or Mihomo IPv6 Fake-IP fc00::/18
            if (segs[0] & 0xffc0) == 0xfe80 || (segs[0] & 0xfffc) == 0xfc00 {
                return true;
            }
            false
        }
    }
}

pub fn is_ip_literal(host: &str) -> bool {
    let clean = host.trim().trim_start_matches('[').trim_end_matches(']');
    clean.parse::<IpAddr>().is_ok()
}

fn build_direct_doh_client() -> Result<Client, String> {
    Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(6))
        .connect_timeout(Duration::from_secs(4))
        .build()
        .map_err(|e| format!("DoH 客户端初始化失败: {e}"))
}

async fn query_doh_single_type(
    client: &Client,
    endpoint: &str,
    domain: &str,
    qtype: &str,
    expected_code: u16,
) -> Result<Vec<IpAddr>, String> {
    let base = endpoint.trim();
    if base.is_empty() {
        return Err("DoH 地址为空".to_string());
    }
    let mut parsed_url = url::Url::parse(base).map_err(|e| format!("无效的 DoH 地址: {e}"))?;
    {
        let mut pairs = parsed_url.query_pairs_mut();
        pairs.append_pair("name", domain);
        pairs.append_pair("type", qtype);
    }

    let resp = client
        .get(parsed_url)
        .header("Accept", "application/dns-json")
        .header("User-Agent", "ConfigBox-Desktop/1.0")
        .send()
        .await
        .map_err(|e| format!("DoH 请求失败: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("DoH HTTP {}", resp.status().as_u16()));
    }

    let parsed: DohResponse = resp
        .json()
        .await
        .map_err(|e| format!("DoH JSON 解析失败: {e}"))?;

    let mut out = Vec::new();
    for ans in parsed.answer {
        if ans.record_type != expected_code {
            continue;
        }
        let raw = ans.data.trim().trim_start_matches('[').trim_end_matches(']');
        if let Ok(ip) = raw.parse::<IpAddr>() {
            if !is_rejected_resolved_ip(&ip) {
                out.push(ip);
            }
        }
    }
    Ok(out)
}

async fn query_doh_dual_stack(client: &Client, endpoint: &str, domain: &str) -> Vec<IpAddr> {
    let (v4_res, v6_res) = tokio::join!(
        query_doh_single_type(client, endpoint, domain, "A", 1),
        query_doh_single_type(client, endpoint, domain, "AAAA", 28)
    );

    let mut result = Vec::new();
    let mut seen = HashSet::new();

    if let Ok(v4s) = v4_res {
        for ip in v4s {
            if ip.is_ipv4() && seen.insert(ip) {
                result.push(ip);
            }
        }
    }
    if let Ok(v6s) = v6_res {
        for ip in v6s {
            if ip.is_ipv6() && seen.insert(ip) {
                result.push(ip);
            }
        }
    }
    result
}

/// Pure Anti-Fake-IP DoH resolver (`no_proxy()` + `198.18.0.0/15` hard block).
/// Returns IPv4 addresses sorted before IPv6 addresses.
pub async fn resolve_domain_ips(domain: &str, doh_url: &str) -> Result<Vec<String>, String> {
    let clean = domain.trim().trim_start_matches('[').trim_end_matches(']');
    if clean.is_empty() {
        return Err("服务器地址为空".to_string());
    }

    if let Ok(ip) = clean.parse::<IpAddr>() {
        if is_rejected_resolved_ip(&ip) {
            return Err(format!("已拦截 Fake-IP 或无效本地地址: {ip}"));
        }
        return Ok(vec![ip.to_string()]);
    }

    let client = build_direct_doh_client()?;
    let primary = if doh_url.trim().is_empty() {
        "https://223.5.5.5/resolve"
    } else {
        doh_url.trim()
    };

    let fallbacks = [
        primary,
        "https://223.5.5.5/resolve",
        "https://223.6.6.6/resolve",
        "https://1.1.1.1/dns-query",
    ];

    let mut tried = HashSet::new();
    for endpoint in fallbacks {
        if !tried.insert(endpoint) {
            continue;
        }
        let ips = query_doh_dual_stack(&client, endpoint, clean).await;
        if !ips.is_empty() {
            return Ok(ips.into_iter().map(|ip| ip.to_string()).collect());
        }
    }

    Err(format!("未能解析到有效真实 IP: {clean}"))
}

/// Bounded concurrent TCP connect latency probe (`Semaphore(32)`).
/// Resolves domains via anti-Fake-IP DoH first so TUN Fake-IP never fakes 1ms handshakes.
pub async fn test_tcp_latency(
    server: &str,
    port: u16,
    timeout_ms: u64,
    doh_url: &str,
) -> Option<u64> {
    let clean = server.trim().trim_start_matches('[').trim_end_matches(']');
    if clean.is_empty() || port == 0 {
        return None;
    }

    let permit = tcp_semaphore().acquire_owned().await.ok()?;
    let _guard = permit;

    let target_ip: IpAddr = if let Ok(ip) = clean.parse::<IpAddr>() {
        if is_rejected_resolved_ip(&ip) {
            return None;
        }
        ip
    } else if let Ok(ips) = resolve_domain_ips(clean, doh_url).await {
        ips.first()?.parse::<IpAddr>().ok()?
    } else {
        // Last-resort OS DNS fallback ONLY if result passes anti-Fake-IP filter
        let mut resolved = tokio::time::timeout(
            Duration::from_millis(2000),
            tokio::net::lookup_host((clean, port)),
        )
        .await
        .ok()?
        .ok()?;
        resolved
            .find(|sa| !is_rejected_resolved_ip(&sa.ip()))
            .map(|sa| sa.ip())?
    };

    let addr = SocketAddr::new(target_ip, port);
    let timeout_dur = Duration::from_millis(timeout_ms.max(200));
    let start = Instant::now();

    match tokio::time::timeout(timeout_dur, TcpStream::connect(addr)).await {
        Ok(Ok(stream)) => {
            let elapsed = (start.elapsed().as_millis() as u64).max(1);
            drop(stream);
            Some(elapsed)
        }
        _ => None,
    }
}

/// Fetches a remote Clash/URI subscription with `User-Agent: clash-verge/v2.0.0`.
/// Returns `(body_without_bom, Option<subscription_userinfo_header>)`.
pub async fn fetch_subscription(url: &str) -> Result<(String, Option<String>), String> {
    let clean_url = url.trim();
    if !clean_url.starts_with("http://") && !clean_url.starts_with("https://") {
        return Err("订阅链接必须以 http:// 或 https:// 开头".to_string());
    }

    let proxy_client = Client::builder()
        .timeout(Duration::from_secs(25))
        .connect_timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("HTTP 客户端初始化失败: {e}"))?;

    let resp = match proxy_client
        .get(clean_url)
        .header("User-Agent", "clash-verge/v2.0.0")
        .send()
        .await
    {
        Ok(r) => r,
        Err(first_err) => {
            let direct_client = Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(25))
                .connect_timeout(Duration::from_secs(12))
                .build()
                .map_err(|_| format!("订阅拉取失败: {first_err}"))?;
            direct_client
                .get(clean_url)
                .header("User-Agent", "clash-verge/v2.0.0")
                .send()
                .await
                .map_err(|e| format!("订阅拉取失败: {e}"))?
        }
    };

    if !resp.status().is_success() {
        return Err(format!("订阅拉取失败: HTTP {}", resp.status().as_u16()));
    }

    let userinfo = resp
        .headers()
        .get("subscription-userinfo")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取订阅内容失败: {e}"))?;
    let body = text.trim_start_matches('\u{feff}').to_string();
    if body.trim().is_empty() {
        return Err("订阅返回内容为空".to_string());
    }

    Ok((body, userinfo))
}

fn is_allowed_lan_ipv4(v4: Ipv4Addr, iface_name: &str) -> bool {
    let o = v4.octets();
    // Exclude loopback 127.*, unspecified 0.*, broadcast/multicast
    if v4.is_loopback() || v4.is_unspecified() || v4.is_broadcast() || o[0] >= 224 {
        return false;
    }
    // Exclude Fake-IP 198.18.0.0/15
    if o[0] == 198 && (o[1] == 18 || o[1] == 19) {
        return false;
    }
    // Exclude link-local 169.254.*
    if o[0] == 169 && o[1] == 254 {
        return false;
    }
    // Exclude Docker / WSL / Hyper-V 172.16.0.0/12
    if o[0] == 172 && (16..=31).contains(&o[1]) {
        return false;
    }

    let lower = iface_name.to_ascii_lowercase();
    let is_tailscale = o[0] == 100 && (64..=127).contains(&o[1]);
    if !is_tailscale
        && (lower.contains("wsl")
            || lower.contains("docker")
            || lower.contains("vethernet")
            || lower.contains("mihomo")
            || lower.contains("clash")
            || lower.contains("sing-box")
            || lower.contains("wintun")
            || lower.contains("utun")
            || lower.contains("loopback"))
    {
        return false;
    }

    // Keep real LAN (192.168.*, 10.*) and Tailscale/ZeroTier (100.64-127.*)
    (o[0] == 192 && o[1] == 168) || o[0] == 10 || is_tailscale
}

fn lan_ip_rank(v4: Ipv4Addr, primary: Option<Ipv4Addr>) -> u8 {
    if Some(v4) == primary {
        return 0;
    }
    let o = v4.octets();
    if o[0] == 192 && o[1] == 168 {
        1
    } else if o[0] == 10 {
        2
    } else if o[0] == 100 && (64..=127).contains(&o[1]) {
        3
    } else {
        4
    }
}

fn detect_primary_outbound_ipv4() -> Option<Ipv4Addr> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("223.5.5.5:80").ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(v4) if is_allowed_lan_ipv4(v4, "") => Some(v4),
        _ => None,
    }
}

/// Enumerates clean physical LAN (`192.168.*`, `10.*`) and Tailscale (`100.64-127.*`) IPv4s,
/// filtering out loopback, Fake-IP, link-local, and Docker/WSL virtual adapters.
pub fn list_lan_ips() -> Vec<String> {
    let primary = detect_primary_outbound_ipv4();
    let mut candidates: Vec<Ipv4Addr> = Vec::new();
    let mut seen: HashSet<Ipv4Addr> = HashSet::new();

    if let Some(p) = primary {
        if seen.insert(p) {
            candidates.push(p);
        }
    }

    if let Ok(ifaces) = list_afinet_netifas() {
        for (name, ip) in ifaces {
            if let IpAddr::V4(v4) = ip {
                if is_allowed_lan_ipv4(v4, &name) && seen.insert(v4) {
                    candidates.push(v4);
                }
            }
        }
    }

    candidates.sort_by_key(|v4| (lan_ip_rank(*v4, primary), v4.octets()));
    candidates.into_iter().map(|ip| ip.to_string()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_anti_fake_ip_filter() {
        assert!(is_rejected_resolved_ip(&"198.18.0.1".parse().unwrap()));
        assert!(is_rejected_resolved_ip(&"198.19.255.254".parse().unwrap()));
        assert!(is_rejected_resolved_ip(&"127.0.0.1".parse().unwrap()));
        assert!(is_rejected_resolved_ip(&"0.0.0.0".parse().unwrap()));
        assert!(!is_rejected_resolved_ip(&"1.1.1.1".parse().unwrap()));
        assert!(!is_rejected_resolved_ip(&"198.20.1.1".parse().unwrap()));
    }

    #[test]
    fn test_lan_ip_filtering() {
        assert!(is_allowed_lan_ipv4("192.168.1.10".parse().unwrap(), "eth0"));
        assert!(is_allowed_lan_ipv4("10.0.0.5".parse().unwrap(), "wlan0"));
        assert!(is_allowed_lan_ipv4("100.101.102.103".parse().unwrap(), "Tailscale"));
        assert!(!is_allowed_lan_ipv4("198.18.0.1".parse().unwrap(), "Meta"));
        assert!(!is_allowed_lan_ipv4("172.24.0.1".parse().unwrap(), "vEthernet (WSL)"));
        assert!(!is_allowed_lan_ipv4("169.254.1.2".parse().unwrap(), "eth0"));
    }
}
