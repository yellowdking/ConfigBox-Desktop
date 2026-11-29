use std::collections::HashMap;

use base64::Engine as _;
use indexmap::IndexMap;
use percent_encoding::percent_decode_str;
use serde_yaml_ng::{Mapping, Value};

use crate::models::{new_short_id, NodeSource, ProxyNode};
use crate::yaml_codec::{dump_map, str_key, YamlMap};

const SUPPORTED_SCHEMES: &[&str] = &[
    "socks5",
    "socks",
    "http",
    "https",
    "trojan",
    "vless",
    "vmess",
    "hysteria2",
    "hy2",
    "tuic",
    "ss",
];

pub fn looks_like_uri_list(text: &str) -> bool {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .any(|line| {
            if let Some(idx) = line.find("://") {
                if idx > 0 {
                    let scheme = line[..idx].to_ascii_lowercase();
                    return SUPPORTED_SCHEMES.contains(&scheme.as_str());
                }
            }
            false
        })
}

pub fn try_decode_base64_subscription(text: &str) -> Option<String> {
    let trimmed = text.trim_start_matches('\u{FEFF}');
    let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.len() < 12 {
        return None;
    }
    if !compact
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=' | b'_' | b'-'))
    {
        return None;
    }
    let decoded = decode_base64(&compact).ok()?;
    if decoded.trim().is_empty() {
        return None;
    }
    if decoded
        .chars()
        .any(|c| c.is_control() && c != '\n' && c != '\r' && c != '\t')
    {
        return None;
    }
    Some(decoded)
}

pub fn parse_uri(uri: &str) -> Result<ProxyNode, String> {
    let trimmed = uri.trim();
    let Some(scheme_idx) = trimmed.find("://") else {
        return Err(
            "URI 格式错误，缺少协议头（如 vless://、trojan://、ss://、vmess://）".to_string(),
        );
    };
    let scheme = trimmed[..scheme_idx].to_ascii_lowercase();
    match scheme.as_str() {
        "socks5" | "socks" => parse_socks_or_http(trimmed, "socks5"),
        "http" | "https" => parse_socks_or_http(trimmed, "http"),
        "trojan" => parse_trojan(trimmed),
        "vless" => parse_vless(trimmed),
        "vmess" => parse_vmess(trimmed),
        "hysteria2" | "hy2" => parse_hysteria2(trimmed),
        "tuic" => parse_tuic(trimmed),
        "ss" => parse_shadowsocks(trimmed),
        _ => Err(format!("暂不支持该协议 URI：{scheme}，请改用 YAML 手动导入")),
    }
}

pub fn parse_batch_lenient(text: &str) -> (Vec<ProxyNode>, usize) {
    let mut nodes = Vec::new();
    let mut skipped = 0usize;
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        match parse_uri(line) {
            Ok(node) => nodes.push(node),
            Err(_) => skipped += 1,
        }
    }
    (nodes, skipped)
}

struct ParsedAuthorityUri {
    server: String,
    port: u16,
    raw_user_info: Option<String>,
    query: HashMap<String, String>,
    fragment: Option<String>,
}

fn parse_authority_uri(raw: &str, default_port: u16) -> Result<ParsedAuthorityUri, String> {
    let (main_part, fragment) = split_fragment(raw);
    let Some(scheme_idx) = main_part.find("://") else {
        return Err("URI 缺少协议头".to_string());
    };
    let rest = &main_part[scheme_idx + 3..];
    let (before_query, raw_query) = match rest.find('?') {
        Some(q_idx) => (&rest[..q_idx], Some(&rest[q_idx + 1..])),
        None => (rest, None),
    };
    let authority = match before_query.find('/') {
        Some(slash_idx) => &before_query[..slash_idx],
        None => before_query,
    };
    if authority.trim().is_empty() {
        return Err("缺少服务器地址".to_string());
    }
    let (raw_user_info, host_port) = match authority.rfind('@') {
        Some(at_idx) => (
            Some(authority[..at_idx].to_string()),
            &authority[at_idx + 1..],
        ),
        None => (None, authority),
    };
    let (server, port) = split_host_port(host_port, default_port)?;
    if server.is_empty() {
        return Err("缺少服务器地址".to_string());
    }
    let query = parse_query(raw_query);
    Ok(ParsedAuthorityUri {
        server,
        port,
        raw_user_info,
        query,
        fragment,
    })
}

fn parse_socks_or_http(raw: &str, proxy_type: &str) -> Result<ProxyNode, String> {
    let is_https = raw
        .get(..8)
        .map(|s| s.eq_ignore_ascii_case("https://"))
        .unwrap_or(false);
    let default_port = if proxy_type == "socks5" {
        1080
    } else if is_https {
        443
    } else {
        8080
    };
    let parsed = parse_authority_uri(raw, default_port)?;
    let name = parsed
        .fragment
        .unwrap_or_else(|| format!("{proxy_type}-{}:{}", parsed.server, parsed.port));

    let mut map: YamlMap = IndexMap::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String(proxy_type.to_string()));
    map.insert("server".into(), Value::String(parsed.server.clone()));
    map.insert("port".into(), Value::Number(parsed.port.into()));
    map.insert("udp".into(), Value::Bool(true));

    if let Some(user_info) = parsed.raw_user_info.as_deref() {
        if !user_info.trim().is_empty() {
            if let Some((u, p)) = user_info.split_once(':') {
                map.insert("username".into(), Value::String(url_decode(u)));
                map.insert("password".into(), Value::String(url_decode(p)));
            } else {
                map.insert("username".into(), Value::String(url_decode(user_info)));
            }
        }
    }
    if is_https {
        map.insert("tls".into(), Value::Bool(true));
    }

    Ok(build_custom_node(name, proxy_type, parsed.server, parsed.port, &map))
}

fn parse_trojan(raw: &str) -> Result<ProxyNode, String> {
    let parsed = parse_authority_uri(raw, 443)?;
    let password = url_decode(parsed.raw_user_info.as_deref().unwrap_or(""));
    let name = parsed
        .fragment
        .unwrap_or_else(|| format!("trojan-{}", parsed.server));

    let mut map: YamlMap = IndexMap::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("trojan".into()));
    map.insert("server".into(), Value::String(parsed.server.clone()));
    map.insert("port".into(), Value::Number(parsed.port.into()));
    map.insert("password".into(), Value::String(password));
    map.insert("udp".into(), Value::Bool(true));

    if let Some(sni) = non_blank(parsed.query.get("sni")) {
        map.insert("sni".into(), Value::String(sni));
    }
    if let Some(fp) = non_blank(parsed.query.get("fp")) {
        map.insert("client-fingerprint".into(), Value::String(fp));
    }
    if let Some(alpn) = parse_alpn(parsed.query.get("alpn").map(String::as_str)) {
        map.insert("alpn".into(), alpn);
    }
    if is_truthy_flag(parsed.query.get("allowInsecure"))
        || is_truthy_flag(parsed.query.get("insecure"))
    {
        map.insert("skip-cert-verify".into(), Value::Bool(true));
    }
    apply_transport_options(&mut map, &parsed.query);

    Ok(build_custom_node(name, "trojan", parsed.server, parsed.port, &map))
}

fn parse_vless(raw: &str) -> Result<ProxyNode, String> {
    let parsed = parse_authority_uri(raw, 443)?;
    let uuid = url_decode(parsed.raw_user_info.as_deref().unwrap_or(""));
    let name = parsed
        .fragment
        .unwrap_or_else(|| format!("vless-{}", parsed.server));

    let mut map: YamlMap = IndexMap::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("vless".into()));
    map.insert("server".into(), Value::String(parsed.server.clone()));
    map.insert("port".into(), Value::Number(parsed.port.into()));
    map.insert("uuid".into(), Value::String(uuid));
    map.insert("udp".into(), Value::Bool(true));

    let security = parsed
        .query
        .get("security")
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if security == "tls" || security == "reality" {
        map.insert("tls".into(), Value::Bool(true));
    }
    if let Some(sni) = non_blank(parsed.query.get("sni")) {
        map.insert("servername".into(), Value::String(sni));
    }
    if let Some(flow) = non_blank(parsed.query.get("flow")) {
        map.insert("flow".into(), Value::String(flow));
    }
    if let Some(fp) = non_blank(parsed.query.get("fp")) {
        map.insert("client-fingerprint".into(), Value::String(fp));
    }
    if let Some(alpn) = parse_alpn(parsed.query.get("alpn").map(String::as_str)) {
        map.insert("alpn".into(), alpn);
    }
    if is_truthy_flag(parsed.query.get("allowInsecure"))
        || is_truthy_flag(parsed.query.get("insecure"))
    {
        map.insert("skip-cert-verify".into(), Value::Bool(true));
    }
    if security == "reality" {
        let mut reality = Mapping::new();
        if let Some(pbk) = non_blank(parsed.query.get("pbk")) {
            reality.insert(str_key("public-key"), Value::String(pbk));
        }
        if let Some(sid) = parsed.query.get("sid") {
            reality.insert(str_key("short-id"), Value::String(sid.clone()));
        }
        if !reality.is_empty() {
            map.insert("reality-opts".into(), Value::Mapping(reality));
        }
    }
    apply_transport_options(&mut map, &parsed.query);

    Ok(build_custom_node(name, "vless", parsed.server, parsed.port, &map))
}

fn parse_vmess(raw: &str) -> Result<ProxyNode, String> {
    let (main_part, fragment) = split_fragment(raw);
    let Some(scheme_idx) = main_part.find("://") else {
        return Err("VMess URI 缺少协议头".to_string());
    };
    let encoded = main_part[scheme_idx + 3..].trim();
    let json_text = decode_base64(encoded).map_err(|_| "VMess Base64 解码失败".to_string())?;
    let val: serde_json::Value =
        serde_json::from_str(&json_text).map_err(|_| "VMess Base64 JSON 格式无效".to_string())?;
    let Some(obj) = val.as_object() else {
        return Err("VMess Base64 JSON 格式无效".to_string());
    };

    let get_str = |key: &str| -> String {
        match obj.get(key) {
            Some(serde_json::Value::String(s)) => s.trim().to_string(),
            Some(serde_json::Value::Number(n)) => n.to_string(),
            Some(serde_json::Value::Bool(b)) => b.to_string(),
            _ => String::new(),
        }
    };

    let server = strip_ipv6_brackets(&get_str("add")).ok_or_else(|| "VMess 缺少服务器地址 (add)".to_string())?;
    let port: u16 = obj
        .get("port")
        .and_then(|v| {
            v.as_u64()
                .and_then(|n| u16::try_from(n).ok())
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u16>().ok()))
        })
        .filter(|&p| p > 0)
        .unwrap_or(443);

    let uuid = get_str("id");
    if uuid.is_empty() {
        return Err("VMess 缺少 UUID (id)".to_string());
    }
    let aid: u64 = obj
        .get("aid")
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
        })
        .unwrap_or(0);

    let scy = get_str("scy");
    let cipher = if scy.is_empty() {
        let alt = get_str("cipher");
        if alt.is_empty() {
            "auto".to_string()
        } else {
            alt
        }
    } else {
        scy
    };

    let ps = get_str("ps");
    let name = if !ps.is_empty() {
        ps
    } else if let Some(frag) = fragment {
        frag
    } else {
        format!("vmess-{server}")
    };

    let tls_str = get_str("tls");
    let tls = tls_str.eq_ignore_ascii_case("tls") || tls_str.eq_ignore_ascii_case("true");
    let host = get_str("host");
    let raw_sni = get_str("sni");
    let sni = if raw_sni.is_empty() {
        host.clone()
    } else {
        raw_sni
    };
    let net = get_str("net").to_ascii_lowercase();
    let path = get_str("path");
    let fp = get_str("fp");
    let alpn_str = get_str("alpn");

    let mut map: YamlMap = IndexMap::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("vmess".into()));
    map.insert("server".into(), Value::String(server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    map.insert("uuid".into(), Value::String(uuid));
    map.insert("alterId".into(), Value::Number(aid.into()));
    map.insert("cipher".into(), Value::String(cipher));
    map.insert("udp".into(), Value::Bool(true));

    if tls {
        map.insert("tls".into(), Value::Bool(true));
        if !sni.is_empty() {
            map.insert("servername".into(), Value::String(sni));
        }
    }
    if !fp.is_empty() {
        map.insert("client-fingerprint".into(), Value::String(fp));
    }
    if let Some(alpn) = parse_alpn(Some(alpn_str.as_str())) {
        map.insert("alpn".into(), alpn);
    }
    if get_str("skip-cert-verify").eq_ignore_ascii_case("true") {
        map.insert("skip-cert-verify".into(), Value::Bool(true));
    }

    let mut synthetic_query = HashMap::new();
    if !net.is_empty() {
        synthetic_query.insert("type".to_string(), net.clone());
    }
    if !path.is_empty() {
        synthetic_query.insert("path".to_string(), path.clone());
    }
    if !host.is_empty() {
        synthetic_query.insert("host".to_string(), host);
    }
    if net == "grpc" && !path.is_empty() {
        synthetic_query.insert("serviceName".to_string(), path);
    }
    apply_transport_options(&mut map, &synthetic_query);

    Ok(build_custom_node(name, "vmess", server, port, &map))
}

fn parse_hysteria2(raw: &str) -> Result<ProxyNode, String> {
    let normalized = if raw
        .get(..6)
        .map(|s| s.eq_ignore_ascii_case("hy2://"))
        .unwrap_or(false)
    {
        format!("hysteria2://{}", &raw[6..])
    } else {
        raw.to_string()
    };
    let parsed = parse_authority_uri(&normalized, 443)?;
    let password = url_decode(parsed.raw_user_info.as_deref().unwrap_or(""));
    let name = parsed
        .fragment
        .unwrap_or_else(|| format!("hy2-{}", parsed.server));

    let mut map: YamlMap = IndexMap::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("hysteria2".into()));
    map.insert("server".into(), Value::String(parsed.server.clone()));
    map.insert("port".into(), Value::Number(parsed.port.into()));
    map.insert("password".into(), Value::String(password));
    map.insert("udp".into(), Value::Bool(true));

    if let Some(sni) = non_blank(parsed.query.get("sni")) {
        map.insert("sni".into(), Value::String(sni));
    }
    if let Some(alpn) = parse_alpn(parsed.query.get("alpn").map(String::as_str)) {
        map.insert("alpn".into(), alpn);
    }
    if let Some(obfs) = non_blank(parsed.query.get("obfs")) {
        if obfs != "none" {
            map.insert("obfs".into(), Value::String(obfs));
            if let Some(obfs_pwd) = non_blank(parsed.query.get("obfs-password")) {
                map.insert("obfs-password".into(), Value::String(obfs_pwd));
            }
        }
    }
    if is_truthy_flag(parsed.query.get("insecure"))
        || is_truthy_flag(parsed.query.get("allowInsecure"))
    {
        map.insert("skip-cert-verify".into(), Value::Bool(true));
    }

    Ok(build_custom_node(
        name,
        "hysteria2",
        parsed.server,
        parsed.port,
        &map,
    ))
}

fn parse_tuic(raw: &str) -> Result<ProxyNode, String> {
    let parsed = parse_authority_uri(raw, 443)?;
    let decoded_auth = url_decode(parsed.raw_user_info.as_deref().unwrap_or(""));
    let name = parsed
        .fragment
        .unwrap_or_else(|| format!("tuic-{}", parsed.server));

    let mut map: YamlMap = IndexMap::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("tuic".into()));
    map.insert("server".into(), Value::String(parsed.server.clone()));
    map.insert("port".into(), Value::Number(parsed.port.into()));
    map.insert("udp".into(), Value::Bool(true));

    if let Some((uuid, password)) = decoded_auth.split_once(':') {
        map.insert("uuid".into(), Value::String(uuid.to_string()));
        map.insert("password".into(), Value::String(password.to_string()));
    } else if let Some(pwd) = non_blank(parsed.query.get("password")) {
        map.insert("uuid".into(), Value::String(decoded_auth));
        map.insert("password".into(), Value::String(pwd));
    } else if !decoded_auth.is_empty() {
        map.insert("token".into(), Value::String(decoded_auth));
    }

    if let Some(sni) = non_blank(parsed.query.get("sni")) {
        map.insert("sni".into(), Value::String(sni));
    }
    if let Some(alpn) = parse_alpn(parsed.query.get("alpn").map(String::as_str)) {
        map.insert("alpn".into(), alpn);
    }
    if let Some(cc) = non_blank(
        parsed
            .query
            .get("congestion_control")
            .or_else(|| parsed.query.get("congestion-controller")),
    ) {
        map.insert("congestion-controller".into(), Value::String(cc));
    }
    if let Some(relay_mode) = non_blank(
        parsed
            .query
            .get("udp_relay_mode")
            .or_else(|| parsed.query.get("udp-relay-mode")),
    ) {
        map.insert("udp-relay-mode".into(), Value::String(relay_mode));
    }
    if is_truthy_flag(parsed.query.get("disable_sni"))
        || is_truthy_flag(parsed.query.get("disable-sni"))
    {
        map.insert("disable-sni".into(), Value::Bool(true));
    }
    if is_truthy_flag(parsed.query.get("reduce_rtt"))
        || is_truthy_flag(parsed.query.get("reduce-rtt"))
    {
        map.insert("reduce-rtt".into(), Value::Bool(true));
    }
    if is_truthy_flag(parsed.query.get("allow_insecure"))
        || is_truthy_flag(parsed.query.get("allowInsecure"))
        || is_truthy_flag(parsed.query.get("insecure"))
    {
        map.insert("skip-cert-verify".into(), Value::Bool(true));
    }

    Ok(build_custom_node(name, "tuic", parsed.server, parsed.port, &map))
}

fn parse_shadowsocks(raw: &str) -> Result<ProxyNode, String> {
    let (main_with_scheme, fragment) = split_fragment(raw);
    let Some(scheme_idx) = main_with_scheme.find("://") else {
        return Err("Shadowsocks URI 缺少协议头".to_string());
    };
    let main_part = &main_with_scheme[scheme_idx + 3..];
    let name = fragment.unwrap_or_else(|| "ss-node".to_string());

    let (method, password, server, port) = if let Some(at_idx) = main_part.rfind('@') {
        let cred_part = &main_part[..at_idx];
        let after_at = &main_part[at_idx + 1..];
        let host_port = after_at
            .split('?')
            .next()
            .unwrap_or(after_at)
            .split('/')
            .next()
            .unwrap_or(after_at);
        let decoded_cred = if cred_part.contains(':') {
            url_decode(cred_part)
        } else {
            decode_base64(cred_part).map_err(|_| "Shadowsocks 凭证 Base64 解码失败".to_string())?
        };
        let (m, p) = decoded_cred
            .split_once(':')
            .map(|(m, p)| (m.to_string(), p.to_string()))
            .unwrap_or_else(|| (decoded_cred, String::new()));
        let (s, pt) = split_host_port(host_port, 8388)?;
        (m, p, s, pt)
    } else {
        let clean_b64 = main_part
            .split('?')
            .next()
            .unwrap_or(main_part)
            .trim_end_matches('/');
        let decoded =
            decode_base64(clean_b64).map_err(|_| "Shadowsocks Base64 解码失败".to_string())?;
        let Some((cred, host_port)) = decoded.rfind('@').map(|i| (&decoded[..i], &decoded[i + 1..]))
        else {
            return Err("Shadowsocks URI 缺少服务器地址".to_string());
        };
        let (m, p) = cred
            .split_once(':')
            .map(|(m, p)| (m.to_string(), p.to_string()))
            .unwrap_or_else(|| (cred.to_string(), String::new()));
        let (s, pt) = split_host_port(host_port, 8388)?;
        (m, p, s, pt)
    };

    if server.trim().is_empty() {
        return Err("Shadowsocks URI 缺少服务器地址".to_string());
    }
    if method.trim().is_empty() {
        return Err("Shadowsocks URI 缺少加密方式".to_string());
    }

    let mut map: YamlMap = IndexMap::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("ss".into()));
    map.insert("server".into(), Value::String(server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    map.insert("cipher".into(), Value::String(method));
    map.insert("password".into(), Value::String(password));
    map.insert("udp".into(), Value::Bool(true));

    Ok(build_custom_node(name, "ss", server, port, &map))
}

fn apply_transport_options(map: &mut YamlMap, query: &HashMap<String, String>) {
    let Some(network) = query
        .get("type")
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s != "tcp")
    else {
        return;
    };

    map.insert("network".into(), Value::String(network.clone()));
    match network.as_str() {
        "ws" => {
            let mut ws_opts = Mapping::new();
            if let Some(path) = non_blank(query.get("path")) {
                ws_opts.insert(str_key("path"), Value::String(path));
            }
            if let Some(host) = non_blank(query.get("host")) {
                let mut headers = Mapping::new();
                headers.insert(str_key("Host"), Value::String(host));
                ws_opts.insert(str_key("headers"), Value::Mapping(headers));
            }
            if !ws_opts.is_empty() {
                map.insert("ws-opts".into(), Value::Mapping(ws_opts));
            }
        }
        "grpc" => {
            let svc_name = non_blank(query.get("serviceName"))
                .or_else(|| non_blank(query.get("path")));
            if let Some(svc) = svc_name {
                let mut grpc_opts = Mapping::new();
                grpc_opts.insert(str_key("grpc-service-name"), Value::String(svc));
                map.insert("grpc-opts".into(), Value::Mapping(grpc_opts));
            }
        }
        "h2" => {
            let mut h2_opts = Mapping::new();
            if let Some(path) = non_blank(query.get("path")) {
                h2_opts.insert(str_key("path"), Value::String(path));
            }
            if let Some(host) = non_blank(query.get("host")) {
                h2_opts.insert(str_key("host"), Value::Sequence(vec![Value::String(host)]));
            }
            if !h2_opts.is_empty() {
                map.insert("h2-opts".into(), Value::Mapping(h2_opts));
            }
        }
        _ => {}
    }
}

fn build_custom_node(
    name: String,
    proxy_type: &str,
    server: String,
    port: u16,
    map: &YamlMap,
) -> ProxyNode {
    ProxyNode {
        id: new_short_id(),
        name,
        proxy_type: proxy_type.to_string(),
        server,
        port,
        udp: true,
        dialer_proxy: None,
        source: NodeSource::Custom,
        subscription_id: None,
        origin_profile_id: None,
        origin_profile_name: None,
        original_domain: None,
        raw_yaml: dump_map(map),
    }
}

fn parse_alpn(raw: Option<&str>) -> Option<Value> {
    let items: Vec<Value> = raw?
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| Value::String(s.to_string()))
        .collect();
    if items.is_empty() {
        None
    } else {
        Some(Value::Sequence(items))
    }
}

fn non_blank(val: Option<&String>) -> Option<String> {
    val.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn is_truthy_flag(val: Option<&String>) -> bool {
    matches!(
        val.map(|s| s.trim().to_ascii_lowercase()).as_deref(),
        Some("1" | "true")
    )
}

fn split_fragment(raw: &str) -> (&str, Option<String>) {
    match raw.find('#') {
        Some(idx) => {
            let main = &raw[..idx];
            let frag = url_decode(&raw[idx + 1..]);
            let clean_frag = frag.trim();
            let frag_opt = if clean_frag.is_empty() {
                None
            } else {
                Some(clean_frag.to_string())
            };
            (main, frag_opt)
        }
        None => (raw, None),
    }
}

fn strip_ipv6_brackets(host: &str) -> Option<String> {
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return None;
    }
    let stripped = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed)
        .trim();
    if stripped.is_empty() {
        None
    } else {
        Some(stripped.to_string())
    }
}

fn split_host_port(host_port: &str, default_port: u16) -> Result<(String, u16), String> {
    let clean = host_port.trim();
    if clean.is_empty() {
        return Err("缺少服务器地址".to_string());
    }
    if let Some(after_open) = clean.strip_prefix('[') {
        let Some(end_idx) = after_open.find(']') else {
            return Err("IPv6 地址缺少右括号".to_string());
        };
        let host = after_open[..end_idx].trim().to_string();
        let rest = after_open[end_idx + 1..].trim();
        let port = if rest.is_empty() {
            default_port
        } else if let Some(port_str) = rest.strip_prefix(':') {
            if port_str.is_empty() {
                default_port
            } else {
                port_str
                    .parse::<u16>()
                    .ok()
                    .filter(|&p| p > 0)
                    .ok_or_else(|| "端口号无效".to_string())?
            }
        } else {
            return Err("IPv6 主机端口格式错误".to_string());
        };
        return Ok((host, port));
    }

    if let Some(colon_idx) = clean.rfind(':') {
        if colon_idx > 0 && !clean[..colon_idx].contains(':') {
            let host = clean[..colon_idx].trim().to_string();
            let port_str = clean[colon_idx + 1..].trim();
            let port = if port_str.is_empty() {
                default_port
            } else {
                port_str
                    .parse::<u16>()
                    .ok()
                    .filter(|&p| p > 0)
                    .ok_or_else(|| "端口号无效".to_string())?
            };
            return Ok((host, port));
        }
    }

    Ok((clean.to_string(), default_port))
}

fn parse_query(raw_query: Option<&str>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(q) = raw_query else {
        return out;
    };
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            let clean_k = url_decode(k);
            if !clean_k.is_empty() {
                out.insert(clean_k, url_decode(v));
            }
        }
    }
    out
}

fn url_decode(value: &str) -> String {
    percent_decode_str(value)
        .decode_utf8()
        .map(|cow| cow.into_owned())
        .unwrap_or_else(|_| value.to_string())
}

fn decode_base64(input: &str) -> Result<String, String> {
    let mut clean: String = input
        .chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| match c {
            '-' => '+',
            '_' => '/',
            other => other,
        })
        .collect();

    let trimmed_no_pad = clean.trim_end_matches('=');
    clean = trimmed_no_pad.to_string();
    match clean.len() % 4 {
        0 => {}
        2 => clean.push_str("=="),
        3 => clean.push('='),
        _ => return Err("Base64 长度无效".to_string()),
    }

    let bytes = base64::engine::general_purpose::STANDARD
        .decode(clean.as_bytes())
        .map_err(|e| e.to_string())?;
    String::from_utf8(bytes).map_err(|e| e.to_string())
}
