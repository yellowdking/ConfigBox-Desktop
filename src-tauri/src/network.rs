use reqwest::Client;
use serde::Deserialize;
use std::collections::HashSet;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::net::TcpStream;
use tokio::sync::Semaphore;

pub const DEFAULT_DOH_URL: &str = "https://1.12.12.12/resolve";

static TCP_SEMAPHORE: OnceLock<Arc<Semaphore>> = OnceLock::new();
static DIRECT_DOH_CLIENT: OnceLock<Client> = OnceLock::new();
static PROXY_DOH_CLIENT: OnceLock<Client> = OnceLock::new();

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

/// Returns true if an IP address is Fake-IP (`198.18.0.0/15`, `fc00::/18`), loopback, unspecified,
/// `0.0.0.0/8` sinkhole, link-local, multicast, or broadcast.
pub fn is_rejected_resolved_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            if o[0] == 0
                || v4.is_loopback()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
            {
                return true;
            }
            // Hard-reject Clash TUN Fake-IP CIDR 198.18.0.0/15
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
            // Link-local fe80::/10 or IPv6 Fake-IP fc00::/18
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

pub fn filter_resolved_socket_addrs<I>(addrs: I) -> Vec<IpAddr>
where
    I: IntoIterator<Item = SocketAddr>,
{
    let mut v4s = Vec::new();
    let mut v6s = Vec::new();
    let mut seen = HashSet::new();
    for sa in addrs {
        let ip = sa.ip();
        if is_rejected_resolved_ip(&ip) || !seen.insert(ip) {
            continue;
        }
        if ip.is_ipv4() {
            v4s.push(ip);
        } else {
            v6s.push(ip);
        }
    }
    v4s.extend(v6s);
    v4s
}

fn direct_doh_client() -> Result<&'static Client, String> {
    if let Some(c) = DIRECT_DOH_CLIENT.get() {
        return Ok(c);
    }
    let built = Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(3500))
        .connect_timeout(Duration::from_millis(1800))
        .build()
        .map_err(|e| format!("DoH 直连客户端初始化失败: {e}"))?;
    let _ = DIRECT_DOH_CLIENT.set(built);
    DIRECT_DOH_CLIENT
        .get()
        .ok_or_else(|| "DoH 直连客户端初始化失败".to_string())
}

fn proxy_doh_client() -> Result<&'static Client, String> {
    if let Some(c) = PROXY_DOH_CLIENT.get() {
        return Ok(c);
    }
    let built = Client::builder()
        .timeout(Duration::from_millis(4000))
        .connect_timeout(Duration::from_millis(2200))
        .build()
        .map_err(|e| format!("DoH 客户端初始化失败: {e}"))?;
    let _ = PROXY_DOH_CLIENT.set(built);
    PROXY_DOH_CLIENT
        .get()
        .ok_or_else(|| "DoH 客户端初始化失败".to_string())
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
        .header("User-Agent", "ConfigBox-Desktop/1.3")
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

async fn query_doh_dual_stack(client: &Client, endpoint: &str, domain: &str) -> (Vec<IpAddr>, bool) {
    let (v4_res, v6_res) = tokio::join!(
        query_doh_single_type(client, endpoint, domain, "A", 1),
        query_doh_single_type(client, endpoint, domain, "AAAA", 28)
    );

    let any_http_ok = v4_res.is_ok() || v6_res.is_ok();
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
    (result, any_http_ok)
}

fn provider_group_of(endpoint: &str) -> Option<&'static str> {
    if endpoint.contains("1.12.12.12")
        || endpoint.contains("120.53.53.53")
        || endpoint.contains("doh.pub")
    {
        Some("dnspod")
    } else if endpoint.contains("223.5.5.5")
        || endpoint.contains("223.6.6.6")
        || endpoint.contains("alidns.com")
    {
        Some("alidns")
    } else {
        None
    }
}

async fn try_doh_endpoints(client: &Client, endpoints: &[&str], domain: &str) -> Vec<IpAddr> {
    let mut tried = HashSet::new();
    let mut answered_empty_groups = HashSet::new();

    for &endpoint in endpoints {
        let ep = endpoint.trim();
        if ep.is_empty() || !tried.insert(ep) {
            continue;
        }
        if let Some(group) = provider_group_of(ep) {
            if answered_empty_groups.contains(group) {
                continue;
            }
        }
        let (ips, any_http_ok) = query_doh_dual_stack(client, ep, domain).await;
        if !ips.is_empty() {
            return ips;
        }
        if any_http_ok {
            if let Some(group) = provider_group_of(ep) {
                answered_empty_groups.insert(group);
            }
        }
    }
    Vec::new()
}

/// Anti-Fake-IP DNS resolver (`198.18.0.0/15` & `fc00::/18` hard block):
/// 1) Direct (`no_proxy()`) JSON DoH across verified domestic & global endpoints
/// 2) Proxy-aware JSON DoH fallback (for proxy-only networks / overseas GFW-poisoned domains)
/// 3) OS `lookup_host` fallback strictly filtered through `!is_rejected_resolved_ip`
/// Returns IPv4 addresses sorted before IPv6 addresses.
pub async fn resolve_domain_ips(domain: &str, doh_url: &str) -> Result<Vec<String>, String> {
    let clean = domain.trim().trim_start_matches('[').trim_end_matches(']').trim();
    if clean.is_empty() {
        return Err("服务器地址为空".to_string());
    }

    if let Ok(ip) = clean.parse::<IpAddr>() {
        if is_rejected_resolved_ip(&ip) {
            return Err(format!("已拦截 Fake-IP 或无效本地地址: {ip}"));
        }
        return Ok(vec![ip.to_string()]);
    }

    let query_domain = clean.trim_end_matches('.').trim();
    if query_domain.is_empty() {
        return Err("服务器地址为空".to_string());
    }

    let primary = if doh_url.trim().is_empty() {
        DEFAULT_DOH_URL
    } else {
        doh_url.trim()
    };

    if let Ok(direct_client) = direct_doh_client() {
        let direct_endpoints = [
            primary,
            "https://1.12.12.12/resolve",
            "https://120.53.53.53/resolve",
            "https://doh.pub/dns-query",
            "https://223.5.5.5/resolve",
            "https://223.6.6.6/resolve",
            "https://1.1.1.1/dns-query",
            "https://8.8.8.8/resolve",
        ];
        let ips = try_doh_endpoints(direct_client, &direct_endpoints, query_domain).await;
        if !ips.is_empty() {
            return Ok(ips.into_iter().map(|ip| ip.to_string()).collect());
        }
    }

    if let Ok(proxy_client) = proxy_doh_client() {
        let proxy_endpoints = [
            primary,
            "https://1.1.1.1/dns-query",
            "https://8.8.8.8/resolve",
            "https://1.12.12.12/resolve",
            "https://doh.pub/dns-query",
        ];
        let ips = try_doh_endpoints(proxy_client, &proxy_endpoints, query_domain).await;
        if !ips.is_empty() {
            return Ok(ips.into_iter().map(|ip| ip.to_string()).collect());
        }
    }

    if let Ok(Ok(resolved)) = tokio::time::timeout(
        Duration::from_millis(2500),
        tokio::net::lookup_host((query_domain, 443)),
    )
    .await
    {
        let filtered = filter_resolved_socket_addrs(resolved);
        if !filtered.is_empty() {
            return Ok(filtered.into_iter().map(|ip| ip.to_string()).collect());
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_anti_fake_ip_filter() {
        assert!(is_rejected_resolved_ip(&"198.18.0.1".parse().unwrap()));
        assert!(is_rejected_resolved_ip(&"198.19.255.254".parse().unwrap()));
        assert!(is_rejected_resolved_ip(&"127.0.0.1".parse().unwrap()));
        assert!(is_rejected_resolved_ip(&"0.0.0.0".parse().unwrap()));
        assert!(is_rejected_resolved_ip(&"0.0.0.1".parse().unwrap()));
        assert!(is_rejected_resolved_ip(&"169.254.10.20".parse().unwrap()));
        assert!(is_rejected_resolved_ip(&"::1".parse().unwrap()));
        assert!(is_rejected_resolved_ip(&"fc00::1234".parse().unwrap()));
        assert!(is_rejected_resolved_ip(&"fe80::1".parse().unwrap()));
        assert!(is_rejected_resolved_ip(
            &"::ffff:198.18.0.8".parse().unwrap()
        ));
        assert!(!is_rejected_resolved_ip(&"1.1.1.1".parse().unwrap()));
        assert!(!is_rejected_resolved_ip(&"198.20.1.1".parse().unwrap()));
        assert!(!is_rejected_resolved_ip(
            &"2606:4700:4700::1111".parse().unwrap()
        ));

        let raw_addrs: Vec<SocketAddr> = vec![
            "198.18.0.42:443".parse().unwrap(),
            "[fc00::abcd]:443".parse().unwrap(),
            "[2001:4860:4860::8888]:443".parse().unwrap(),
            "93.184.216.34:443".parse().unwrap(),
            "127.0.0.1:443".parse().unwrap(),
            "93.184.216.34:443".parse().unwrap(),
        ];
        let filtered = filter_resolved_socket_addrs(raw_addrs);
        assert_eq!(
            filtered,
            vec![
                "93.184.216.34".parse::<IpAddr>().unwrap(),
                "2001:4860:4860::8888".parse::<IpAddr>().unwrap(),
            ]
        );
    }
}
