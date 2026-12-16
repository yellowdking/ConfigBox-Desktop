use std::collections::HashMap;

use base64::Engine as _;
use indexmap::IndexMap;
use percent_encoding::{percent_decode_str, utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde_yaml_ng::{Mapping, Value};

use crate::models::{new_short_id, NodeSource, ProxyNode};
use crate::yaml_codec::{
    dump_map, parse_map, str_key, val_to_bool, val_to_string, val_to_u16, val_to_u32,
    value_to_map, YamlMap,
};

const URI_COMPONENT_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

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
    "hysteria",
    "hy",
    "tuic",
    "anytls",
    "wireguard",
    "wg",
    "ss",
    "ssr",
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
        "hysteria" | "hy" => parse_hysteria_v1(trimmed),
        "tuic" => parse_tuic(trimmed),
        "anytls" => parse_anytls(trimmed),
        "wireguard" | "wg" => parse_wireguard(trimmed),
        "ss" => parse_shadowsocks(trimmed),
        "ssr" => parse_ssr(trimmed),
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
    if let Some(enc) = non_blank(parsed.query.get("encryption")) {
        if !enc.eq_ignore_ascii_case("none") {
            map.insert("encryption".into(), Value::String(enc));
        }
    }
    if let Some(pkt) = non_blank(
        parsed
            .query
            .get("packet-encoding")
            .or_else(|| parsed.query.get("packetEncoding")),
    ) {
        map.insert("packet-encoding".into(), Value::String(pkt));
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
    if let Some(mport) = non_blank(parsed.query.get("mport")) {
        map.insert("ports".into(), Value::String(mport));
    }
    if let Some(hop_iv) = non_blank(
        parsed
            .query
            .get("hop-interval")
            .or_else(|| parsed.query.get("hop_interval")),
    )
    .and_then(|s| s.parse::<u32>().ok())
    {
        map.insert("hop-interval".into(), Value::Number(hop_iv.into()));
    }
    if let Some(up) = non_blank(
        parsed
            .query
            .get("upmbps")
            .or_else(|| parsed.query.get("up")),
    ) {
        map.insert("up".into(), Value::String(normalize_bandwidth(&up)));
    }
    if let Some(down) = non_blank(
        parsed
            .query
            .get("downmbps")
            .or_else(|| parsed.query.get("down")),
    ) {
        map.insert("down".into(), Value::String(normalize_bandwidth(&down)));
    }
    if let Some(pin) = non_blank(
        parsed
            .query
            .get("pinSHA256")
            .or_else(|| parsed.query.get("pinsha256")),
    ) {
        map.insert("fingerprint".into(), Value::String(pin));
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

    let (method, password, server, port, raw_query) = if let Some(at_idx) = main_part.rfind('@') {
        let cred_part = &main_part[..at_idx];
        let after_at = &main_part[at_idx + 1..];
        let (before_query, q_opt) = match after_at.find('?') {
            Some(q_idx) => (&after_at[..q_idx], Some(&after_at[q_idx + 1..])),
            None => (after_at, None),
        };
        let host_port = before_query.split('/').next().unwrap_or(before_query);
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
        (m, p, s, pt, q_opt)
    } else {
        let (before_query, q_opt) = match main_part.find('?') {
            Some(q_idx) => (&main_part[..q_idx], Some(&main_part[q_idx + 1..])),
            None => (main_part, None),
        };
        let clean_b64 = before_query.trim_end_matches('/');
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
        (m, p, s, pt, q_opt)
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

    let query = parse_query(raw_query);
    if let Some(plugin_raw) = non_blank(query.get("plugin")) {
        apply_ss_plugin(&mut map, &plugin_raw);
    }

    Ok(build_custom_node(name, "ss", server, port, &map))
}

fn apply_ss_plugin(map: &mut YamlMap, plugin_raw: &str) {
    let mut parts = plugin_raw.split(';');
    let Some(raw_name) = parts.next().map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let plugin_name = match raw_name.to_ascii_lowercase().as_str() {
        "obfs-local" | "simple-obfs" | "obfs" => "obfs".to_string(),
        "v2ray-plugin" => "v2ray-plugin".to_string(),
        "shadow-tls" => "shadow-tls".to_string(),
        _ => raw_name.to_string(),
    };
    map.insert("plugin".into(), Value::String(plugin_name.clone()));

    let mut opts = Mapping::new();
    for item in parts {
        let kv = item.trim();
        if kv.is_empty() {
            continue;
        }
        if let Some((k_raw, v_raw)) = kv.split_once('=') {
            let k = k_raw.trim();
            let v = v_raw.trim();
            if k.is_empty() {
                continue;
            }
            let mapped_key = if plugin_name == "obfs" {
                match k {
                    "obfs" => "mode",
                    "obfs-host" => "host",
                    other => other,
                }
            } else {
                k
            };
            if mapped_key == "tls" || mapped_key == "mux" || mapped_key == "fast-open" {
                let bool_val = matches!(v.to_ascii_lowercase().as_str(), "1" | "true");
                opts.insert(str_key(mapped_key), Value::Bool(bool_val));
            } else {
                opts.insert(str_key(mapped_key), Value::String(v.to_string()));
            }
        } else {
            opts.insert(str_key(kv), Value::Bool(true));
        }
    }
    if !opts.is_empty() {
        map.insert("plugin-opts".into(), Value::Mapping(opts));
    }
}

fn parse_hysteria_v1(raw: &str) -> Result<ProxyNode, String> {
    let normalized = if raw
        .get(..5)
        .map(|s| s.eq_ignore_ascii_case("hy://"))
        .unwrap_or(false)
    {
        format!("hysteria://{}", &raw[5..])
    } else {
        raw.to_string()
    };
    let parsed = parse_authority_uri(&normalized, 443)?;
    let name = parsed
        .fragment
        .unwrap_or_else(|| format!("hysteria-{}", parsed.server));

    let mut map: YamlMap = IndexMap::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("hysteria".into()));
    map.insert("server".into(), Value::String(parsed.server.clone()));
    map.insert("port".into(), Value::Number(parsed.port.into()));
    map.insert("udp".into(), Value::Bool(true));

    let auth_str = non_blank(parsed.query.get("auth")).or_else(|| {
        parsed
            .raw_user_info
            .as_deref()
            .map(url_decode)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    });
    if let Some(auth) = auth_str {
        map.insert("auth-str".into(), Value::String(auth));
    }
    if let Some(proto) = non_blank(parsed.query.get("protocol")) {
        map.insert("protocol".into(), Value::String(proto));
    }
    if let Some(sni) = non_blank(
        parsed
            .query
            .get("sni")
            .or_else(|| parsed.query.get("peer")),
    ) {
        map.insert("sni".into(), Value::String(sni));
    }
    if let Some(up) = non_blank(
        parsed
            .query
            .get("upmbps")
            .or_else(|| parsed.query.get("up")),
    ) {
        if let Ok(num) = up.parse::<u64>() {
            map.insert("up".into(), Value::Number(num.into()));
        } else {
            map.insert("up".into(), Value::String(up));
        }
    }
    if let Some(down) = non_blank(
        parsed
            .query
            .get("downmbps")
            .or_else(|| parsed.query.get("down")),
    ) {
        if let Ok(num) = down.parse::<u64>() {
            map.insert("down".into(), Value::Number(num.into()));
        } else {
            map.insert("down".into(), Value::String(down));
        }
    }
    if let Some(alpn) = parse_alpn(parsed.query.get("alpn").map(String::as_str)) {
        map.insert("alpn".into(), alpn);
    }
    if let Some(obfs) = non_blank(parsed.query.get("obfs")) {
        if obfs != "none" {
            map.insert("obfs".into(), Value::String(obfs));
            if let Some(obfs_param) = non_blank(
                parsed
                    .query
                    .get("obfsParam")
                    .or_else(|| parsed.query.get("obfs-password")),
            ) {
                map.insert("obfs-password".into(), Value::String(obfs_param));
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
        "hysteria",
        parsed.server,
        parsed.port,
        &map,
    ))
}

fn parse_anytls(raw: &str) -> Result<ProxyNode, String> {
    let parsed = parse_authority_uri(raw, 443)?;
    let password = url_decode(parsed.raw_user_info.as_deref().unwrap_or(""));
    let name = parsed
        .fragment
        .unwrap_or_else(|| format!("anytls-{}", parsed.server));

    let mut map: YamlMap = IndexMap::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("anytls".into()));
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
    if is_truthy_flag(parsed.query.get("insecure"))
        || is_truthy_flag(parsed.query.get("allowInsecure"))
    {
        map.insert("skip-cert-verify".into(), Value::Bool(true));
    }
    for key in [
        "idle-session-check-interval",
        "idle-session-timeout",
        "min-idle-session",
    ] {
        if let Some(v) = non_blank(parsed.query.get(key)).and_then(|s| s.parse::<u64>().ok()) {
            map.insert(key.into(), Value::Number(v.into()));
        }
    }

    Ok(build_custom_node(
        name,
        "anytls",
        parsed.server,
        parsed.port,
        &map,
    ))
}

fn parse_wireguard(raw: &str) -> Result<ProxyNode, String> {
    let parsed = parse_authority_uri(raw, 51820)?;
    let name = parsed
        .fragment
        .unwrap_or_else(|| format!("wg-{}", parsed.server));

    let private_key = parsed
        .raw_user_info
        .as_deref()
        .map(url_decode)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| non_blank(parsed.query.get("privatekey")))
        .or_else(|| non_blank(parsed.query.get("private-key")))
        .unwrap_or_default();

    let mut map: YamlMap = IndexMap::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("wireguard".into()));
    map.insert("server".into(), Value::String(parsed.server.clone()));
    map.insert("port".into(), Value::Number(parsed.port.into()));
    if !private_key.is_empty() {
        map.insert("private-key".into(), Value::String(private_key));
    }
    if let Some(pub_key) = non_blank(
        parsed
            .query
            .get("publickey")
            .or_else(|| parsed.query.get("public-key"))
            .or_else(|| parsed.query.get("pbk")),
    ) {
        map.insert("public-key".into(), Value::String(pub_key));
    }
    if let Some(psk) = non_blank(
        parsed
            .query
            .get("presharedkey")
            .or_else(|| parsed.query.get("pre-shared-key"))
            .or_else(|| parsed.query.get("psk")),
    ) {
        map.insert("pre-shared-key".into(), Value::String(psk));
    }

    let mut ipv4: Option<String> = None;
    let mut ipv6: Option<String> = None;
    if let Some(addr_raw) = non_blank(
        parsed
            .query
            .get("address")
            .or_else(|| parsed.query.get("local_address"))
            .or_else(|| parsed.query.get("ip")),
    ) {
        for part in addr_raw.split(',') {
            let clean = part.split('/').next().unwrap_or(part).trim();
            if clean.is_empty() {
                continue;
            }
            if clean.contains(':') {
                if ipv6.is_none() {
                    ipv6 = Some(clean.to_string());
                }
            } else if ipv4.is_none() {
                ipv4 = Some(clean.to_string());
            }
        }
    }
    if ipv6.is_none() {
        if let Some(v6) = non_blank(parsed.query.get("ipv6")) {
            let clean = v6.split('/').next().unwrap_or(&v6).trim();
            if !clean.is_empty() {
                ipv6 = Some(clean.to_string());
            }
        }
    }
    if let Some(ip4) = ipv4 {
        map.insert("ip".into(), Value::String(ip4));
    }
    if let Some(ip6) = ipv6 {
        map.insert("ipv6".into(), Value::String(ip6));
    }

    if let Some(mtu) = non_blank(parsed.query.get("mtu")).and_then(|s| s.parse::<u16>().ok()) {
        map.insert("mtu".into(), Value::Number(mtu.into()));
    }
    if let Some(reserved_raw) = non_blank(parsed.query.get("reserved")) {
        let nums: Option<Vec<Value>> = reserved_raw
            .split(',')
            .map(|p| p.trim().parse::<u8>().ok().map(|n| Value::Number(n.into())))
            .collect();
        if let Some(seq) = nums.filter(|s| !s.is_empty()) {
            map.insert("reserved".into(), Value::Sequence(seq));
        } else {
            map.insert("reserved".into(), Value::String(reserved_raw));
        }
    }
    if let Some(allowed) = non_blank(parsed.query.get("allowed-ips")) {
        let items: Vec<Value> = allowed
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| Value::String(s.to_string()))
            .collect();
        if !items.is_empty() {
            map.insert("allowed-ips".into(), Value::Sequence(items));
        }
    } else {
        map.insert(
            "allowed-ips".into(),
            Value::Sequence(vec![
                Value::String("0.0.0.0/0".to_string()),
                Value::String("::/0".to_string()),
            ]),
        );
    }
    if let Some(dns_raw) = non_blank(parsed.query.get("dns")) {
        let dns_items: Vec<Value> = dns_raw
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| Value::String(s.to_string()))
            .collect();
        if !dns_items.is_empty() {
            map.insert("dns".into(), Value::Sequence(dns_items));
            map.insert("remote-dns-resolve".into(), Value::Bool(true));
        }
    } else if is_truthy_flag(parsed.query.get("remote-dns-resolve")) {
        map.insert("remote-dns-resolve".into(), Value::Bool(true));
    }
    map.insert("udp".into(), Value::Bool(true));

    Ok(build_custom_node(
        name,
        "wireguard",
        parsed.server,
        parsed.port,
        &map,
    ))
}

fn parse_ssr(raw: &str) -> Result<ProxyNode, String> {
    let (main_with_scheme, ext_fragment) = split_fragment(raw);
    let Some(scheme_idx) = main_with_scheme.find("://") else {
        return Err("SSR URI 缺少协议头".to_string());
    };
    let encoded = main_with_scheme[scheme_idx + 3..].trim();
    let decoded = decode_base64(encoded).map_err(|_| "SSR Base64 解码失败".to_string())?;
    let (core, raw_query) = match decoded.split_once("/?") {
        Some((c, q)) => (c, Some(q)),
        None => match decoded.split_once('?') {
            Some((c, q)) => (c, Some(q)),
            None => (decoded.as_str(), None),
        },
    };

    let parts: Vec<&str> = core.rsplitn(6, ':').collect();
    if parts.len() != 6 {
        return Err("SSR URI 核心字段数量无效".to_string());
    }
    let b64_pass = parts[0].trim();
    let obfs = parts[1].trim();
    let method = parts[2].trim();
    let protocol = parts[3].trim();
    let port_str = parts[4].trim();
    let host_raw = parts[5].trim();

    let server = strip_ipv6_brackets(host_raw).ok_or_else(|| "SSR 缺少服务器地址".to_string())?;
    let port = port_str
        .parse::<u16>()
        .ok()
        .filter(|&p| p > 0)
        .ok_or_else(|| "SSR 端口号无效".to_string())?;
    if method.is_empty() {
        return Err("SSR 缺少加密方式".to_string());
    }
    let password = if b64_pass.is_empty() {
        String::new()
    } else {
        decode_base64(b64_pass).unwrap_or_else(|_| b64_pass.to_string())
    };

    let query = parse_query(raw_query);
    let remarks = non_blank(query.get("remarks"))
        .and_then(|r| decode_base64(&r).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let name = remarks
        .or(ext_fragment)
        .unwrap_or_else(|| format!("ssr-{server}"));

    let mut map: YamlMap = IndexMap::new();
    map.insert("name".into(), Value::String(name.clone()));
    map.insert("type".into(), Value::String("ssr".into()));
    map.insert("server".into(), Value::String(server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    map.insert("cipher".into(), Value::String(method.to_string()));
    map.insert("password".into(), Value::String(password));
    if !protocol.is_empty() {
        map.insert("protocol".into(), Value::String(protocol.to_string()));
    }
    if !obfs.is_empty() {
        map.insert("obfs".into(), Value::String(obfs.to_string()));
    }
    if let Some(proto_p) = non_blank(query.get("protoparam")).and_then(|v| decode_base64(&v).ok())
    {
        if !proto_p.trim().is_empty() {
            map.insert("protocol-param".into(), Value::String(proto_p));
        }
    }
    if let Some(obfs_p) = non_blank(query.get("obfsparam")).and_then(|v| decode_base64(&v).ok()) {
        if !obfs_p.trim().is_empty() {
            map.insert("obfs-param".into(), Value::String(obfs_p));
        }
    }
    map.insert("udp".into(), Value::Bool(true));

    Ok(build_custom_node(name, "ssr", server, port, &map))
}

fn normalize_bandwidth(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().all(|c| c.is_ascii_digit()) {
        format!("{trimmed} Mbps")
    } else {
        trimmed.to_string()
    }
}

fn apply_transport_options(map: &mut YamlMap, query: &HashMap<String, String>) {
    let Some(network) = query
        .get("type")
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty() && s != "tcp")
    else {
        return;
    };

    let normalized_net = if network == "splithttp" {
        "xhttp".to_string()
    } else if network == "httpupgrade" {
        "ws".to_string()
    } else {
        network.clone()
    };
    map.insert("network".into(), Value::String(normalized_net));

    match network.as_str() {
        "ws" | "httpupgrade" => {
            let mut ws_opts = Mapping::new();
            if network == "httpupgrade" {
                ws_opts.insert(str_key("v2ray-http-upgrade"), Value::Bool(true));
            }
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
        "http" => {
            let mut http_opts = Mapping::new();
            if let Some(path) = non_blank(query.get("path")) {
                http_opts.insert(str_key("path"), Value::Sequence(vec![Value::String(path)]));
            }
            if let Some(host) = non_blank(query.get("host")) {
                let mut headers = Mapping::new();
                headers.insert(str_key("Host"), Value::Sequence(vec![Value::String(host)]));
                http_opts.insert(str_key("headers"), Value::Mapping(headers));
            }
            if !http_opts.is_empty() {
                map.insert("http-opts".into(), Value::Mapping(http_opts));
            }
        }
        "xhttp" | "splithttp" => {
            let mut xhttp_opts = Mapping::new();
            if let Some(path) = non_blank(query.get("path")) {
                xhttp_opts.insert(str_key("path"), Value::String(path));
            }
            if let Some(host) = non_blank(query.get("host")) {
                xhttp_opts.insert(str_key("host"), Value::String(host));
            }
            if let Some(mode) = non_blank(query.get("mode")) {
                xhttp_opts.insert(str_key("mode"), Value::String(mode));
            }
            if !xhttp_opts.is_empty() {
                map.insert("xhttp-opts".into(), Value::Mapping(xhttp_opts));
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
        tags: Vec::new(),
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

// ============================================================================
// Reverse Exporter: ProxyNode -> Shareable Proxy URI
// ============================================================================

fn encode_component(s: &str) -> String {
    utf8_percent_encode(s, URI_COMPONENT_SET).to_string()
}

fn format_host_port(server: &str, port: u16) -> String {
    let clean = server
        .trim()
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(server.trim());
    if clean.contains(':') {
        format!("[{clean}]:{port}")
    } else {
        format!("{clean}:{port}")
    }
}

fn build_query_string(params: &[(&str, String)]) -> String {
    params
        .iter()
        .filter(|(_, v)| !v.is_empty())
        .map(|(k, v)| format!("{}={}", encode_component(k), encode_component(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn extract_alpn_csv(map: &YamlMap) -> Option<String> {
    match map.get("alpn")? {
        Value::Sequence(seq) => {
            let parts: Vec<String> = seq
                .iter()
                .filter_map(|v| val_to_string(Some(v)))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            if parts.is_empty() {
                None
            } else {
                Some(parts.join(","))
            }
        }
        other => val_to_string(Some(other))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
    }
}

fn first_string_or_seq_item(val: Option<&Value>) -> Option<String> {
    match val? {
        Value::Sequence(seq) => seq
            .iter()
            .find_map(|v| val_to_string(Some(v)).filter(|s| !s.trim().is_empty())),
        other => val_to_string(Some(other)).filter(|s| !s.trim().is_empty()),
    }
}

fn map_header_host(map: &YamlMap) -> Option<String> {
    map.iter().find_map(|(k, v)| {
        if k.eq_ignore_ascii_case("host") {
            first_string_or_seq_item(Some(v))
        } else {
            None
        }
    })
}

fn extract_transport_query(map: &YamlMap, params: &mut Vec<(&'static str, String)>) {
    let net_raw = val_to_string(map.get("network"))
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    if net_raw.is_empty() || net_raw == "tcp" {
        return;
    }

    match net_raw.as_str() {
        "ws" | "httpupgrade" => {
            let ws_opts = map.get("ws-opts").and_then(value_to_map);
            let is_hu = net_raw == "httpupgrade"
                || ws_opts
                    .as_ref()
                    .and_then(|w| val_to_bool(w.get("v2ray-http-upgrade")))
                    == Some(true);
            params.push((
                "type",
                if is_hu {
                    "httpupgrade".to_string()
                } else {
                    "ws".to_string()
                },
            ));
            if let Some(opts) = ws_opts {
                if let Some(path) = val_to_string(opts.get("path")).filter(|s| !s.is_empty()) {
                    params.push(("path", path));
                }
                if let Some(host) = opts
                    .get("headers")
                    .and_then(value_to_map)
                    .and_then(|h| map_header_host(&h))
                {
                    params.push(("host", host));
                }
            }
        }
        "grpc" => {
            params.push(("type", "grpc".to_string()));
            if let Some(svc) = map
                .get("grpc-opts")
                .and_then(value_to_map)
                .and_then(|g| val_to_string(g.get("grpc-service-name")))
                .filter(|s| !s.is_empty())
            {
                params.push(("serviceName", svc));
            }
        }
        "h2" => {
            params.push(("type", "h2".to_string()));
            if let Some(opts) = map.get("h2-opts").and_then(value_to_map) {
                if let Some(path) = val_to_string(opts.get("path")).filter(|s| !s.is_empty()) {
                    params.push(("path", path));
                }
                if let Some(host) = first_string_or_seq_item(opts.get("host")) {
                    params.push(("host", host));
                }
            }
        }
        "http" => {
            params.push(("type", "http".to_string()));
            if let Some(opts) = map.get("http-opts").and_then(value_to_map) {
                if let Some(path) = first_string_or_seq_item(opts.get("path")) {
                    params.push(("path", path));
                }
                if let Some(host) = opts
                    .get("headers")
                    .and_then(value_to_map)
                    .and_then(|h| map_header_host(&h))
                {
                    params.push(("host", host));
                }
            }
        }
        "xhttp" | "splithttp" => {
            params.push(("type", "xhttp".to_string()));
            let opts = map
                .get("xhttp-opts")
                .or_else(|| map.get("splithttp-opts"))
                .and_then(value_to_map);
            if let Some(o) = opts {
                if let Some(path) = val_to_string(o.get("path")).filter(|s| !s.is_empty()) {
                    params.push(("path", path));
                }
                if let Some(host) = val_to_string(o.get("host")).filter(|s| !s.is_empty()) {
                    params.push(("host", host));
                }
                if let Some(mode) = val_to_string(o.get("mode")).filter(|s| !s.is_empty()) {
                    params.push(("mode", mode));
                }
            }
        }
        other => {
            params.push(("type", other.to_string()));
        }
    }
}

pub fn node_to_uri(node: &ProxyNode) -> Option<String> {
    let map = parse_map(&node.raw_yaml).unwrap_or_default();
    let name = if !node.name.trim().is_empty() {
        node.name.trim().to_string()
    } else {
        val_to_string(map.get("name"))?.trim().to_string()
    };
    let server = if !node.server.trim().is_empty() {
        node.server.trim().to_string()
    } else {
        val_to_string(map.get("server"))?.trim().to_string()
    };
    let port = if node.port > 0 {
        node.port
    } else {
        val_to_u16(map.get("port")).filter(|&p| p > 0)?
    };
    if server.is_empty() || port == 0 {
        return None;
    }

    let ptype = if !node.proxy_type.trim().is_empty() {
        node.proxy_type.trim().to_ascii_lowercase()
    } else {
        val_to_string(map.get("type"))?.trim().to_ascii_lowercase()
    };
    let hp = format_host_port(&server, port);
    let frag = encode_component(&name);

    match ptype.as_str() {
        "ss" => {
            let cipher = val_to_string(map.get("cipher"))
                .or_else(|| val_to_string(map.get("method")))
                .filter(|s| !s.trim().is_empty())?;
            let password = val_to_string(map.get("password")).unwrap_or_default();
            let cred_b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(format!("{cipher}:{password}").as_bytes());

            let mut query_suffix = String::new();
            if let Some(plugin) = val_to_string(map.get("plugin")).filter(|s| !s.trim().is_empty())
            {
                let sip002_name = if plugin.eq_ignore_ascii_case("obfs")
                    || plugin.eq_ignore_ascii_case("simple-obfs")
                {
                    "obfs-local"
                } else {
                    plugin.as_str()
                };
                let mut segs = vec![sip002_name.to_string()];
                if let Some(opts) = map.get("plugin-opts").and_then(value_to_map) {
                    for (k, v) in opts {
                        let mapped_k = if sip002_name == "obfs-local" {
                            match k.as_str() {
                                "mode" => "obfs",
                                "host" => "obfs-host",
                                other => other,
                            }
                        } else {
                            k.as_str()
                        };
                        if let Some(b) = val_to_bool(Some(&v)) {
                            if b {
                                segs.push(mapped_k.to_string());
                            }
                        } else if let Some(sv) = val_to_string(Some(&v)).filter(|s| !s.is_empty())
                        {
                            segs.push(format!("{mapped_k}={sv}"));
                        }
                    }
                }
                let qs = build_query_string(&[("plugin", segs.join(";"))]);
                if !qs.is_empty() {
                    query_suffix = format!("?{qs}");
                }
            }
            Some(format!("ss://{cred_b64}@{hp}{query_suffix}#{frag}"))
        }
        "ssr" => {
            let cipher = val_to_string(map.get("cipher")).filter(|s| !s.trim().is_empty())?;
            let password = val_to_string(map.get("password")).unwrap_or_default();
            let protocol = val_to_string(map.get("protocol"))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "origin".to_string());
            let obfs = val_to_string(map.get("obfs"))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "plain".to_string());

            let b64_pass =
                base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(password.as_bytes());
            let mut query_parts = Vec::new();
            if let Some(op) =
                val_to_string(map.get("obfs-param")).filter(|s| !s.trim().is_empty())
            {
                let enc =
                    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(op.as_bytes());
                query_parts.push(format!("obfsparam={enc}"));
            }
            if let Some(pp) =
                val_to_string(map.get("protocol-param")).filter(|s| !s.trim().is_empty())
            {
                let enc =
                    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(pp.as_bytes());
                query_parts.push(format!("protoparam={enc}"));
            }
            let b64_remarks =
                base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(name.as_bytes());
            query_parts.push(format!("remarks={b64_remarks}"));

            let raw_host = server
                .trim()
                .strip_prefix('[')
                .and_then(|s| s.strip_suffix(']'))
                .unwrap_or(server.trim());
            let payload = format!(
                "{raw_host}:{port}:{protocol}:{cipher}:{obfs}:{b64_pass}/?{}",
                query_parts.join("&")
            );
            let full_b64 =
                base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(payload.as_bytes());
            Some(format!("ssr://{full_b64}"))
        }
        "vmess" => {
            let uuid = val_to_string(map.get("uuid")).filter(|s| !s.trim().is_empty())?;
            let aid = val_to_u32(map.get("alterId"))
                .or_else(|| val_to_u32(map.get("alterid")))
                .unwrap_or(0);
            let cipher = val_to_string(map.get("cipher"))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "auto".to_string());
            let tls = val_to_bool(map.get("tls")) == Some(true);
            let sni = val_to_string(map.get("servername"))
                .or_else(|| val_to_string(map.get("sni")))
                .unwrap_or_default();
            let fp = val_to_string(map.get("client-fingerprint")).unwrap_or_default();
            let alpn = extract_alpn_csv(&map).unwrap_or_default();

            let mut net_params = Vec::new();
            extract_transport_query(&map, &mut net_params);
            let mut net_val = String::from("tcp");
            let mut host_val = String::new();
            let mut path_val = String::new();
            for (k, v) in net_params {
                match k {
                    "type" => net_val = v,
                    "host" => host_val = v,
                    "path" | "serviceName" => {
                        if path_val.is_empty() {
                            path_val = v;
                        }
                    }
                    _ => {}
                }
            }

            let obj = serde_json::json!({
                "v": "2",
                "ps": name,
                "add": server,
                "port": port.to_string(),
                "id": uuid,
                "aid": aid.to_string(),
                "scy": cipher,
                "net": net_val,
                "type": "none",
                "host": host_val,
                "path": path_val,
                "tls": if tls { "tls" } else { "" },
                "sni": sni,
                "fp": fp,
                "alpn": alpn,
            });
            let b64 = base64::engine::general_purpose::STANDARD.encode(obj.to_string().as_bytes());
            Some(format!("vmess://{b64}"))
        }
        "vless" => {
            let uuid = val_to_string(map.get("uuid")).filter(|s| !s.trim().is_empty())?;
            let mut params: Vec<(&str, String)> = Vec::new();
            let enc = val_to_string(map.get("encryption"))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "none".to_string());
            params.push(("encryption", enc));

            let reality_map = map.get("reality-opts").and_then(value_to_map);
            let security = if reality_map.is_some() {
                "reality"
            } else if val_to_bool(map.get("tls")) == Some(true) {
                "tls"
            } else {
                "none"
            };
            params.push(("security", security.to_string()));

            if let Some(sni) = val_to_string(map.get("servername"))
                .or_else(|| val_to_string(map.get("sni")))
                .filter(|s| !s.is_empty())
            {
                params.push(("sni", sni));
            }
            if let Some(fp) = val_to_string(map.get("client-fingerprint"))
                .or_else(|| val_to_string(map.get("fingerprint")))
                .filter(|s| !s.is_empty())
            {
                params.push(("fp", fp));
            }
            if let Some(alpn) = extract_alpn_csv(&map) {
                params.push(("alpn", alpn));
            }
            if let Some(flow) = val_to_string(map.get("flow")).filter(|s| !s.is_empty()) {
                params.push(("flow", flow));
            }
            if let Some(pkt) =
                val_to_string(map.get("packet-encoding")).filter(|s| !s.is_empty())
            {
                params.push(("packetEncoding", pkt));
            }
            if val_to_bool(map.get("skip-cert-verify")) == Some(true) {
                params.push(("allowInsecure", "1".to_string()));
            }
            if let Some(rm) = reality_map {
                if let Some(pbk) = val_to_string(rm.get("public-key")).filter(|s| !s.is_empty()) {
                    params.push(("pbk", pbk));
                }
                if let Some(sid) = val_to_string(rm.get("short-id")).filter(|s| !s.is_empty()) {
                    params.push(("sid", sid));
                }
            }
            extract_transport_query(&map, &mut params);
            let qs = build_query_string(&params);
            let q = if qs.is_empty() {
                String::new()
            } else {
                format!("?{qs}")
            };
            Some(format!("vless://{}@{hp}{q}#{frag}", encode_component(&uuid)))
        }
        "trojan" => {
            let password = val_to_string(map.get("password")).unwrap_or_default();
            let mut params: Vec<(&str, String)> = Vec::new();
            if let Some(sni) = val_to_string(map.get("sni")).filter(|s| !s.is_empty()) {
                params.push(("sni", sni));
            }
            if let Some(fp) =
                val_to_string(map.get("client-fingerprint")).filter(|s| !s.is_empty())
            {
                params.push(("fp", fp));
            }
            if let Some(alpn) = extract_alpn_csv(&map) {
                params.push(("alpn", alpn));
            }
            if val_to_bool(map.get("skip-cert-verify")) == Some(true) {
                params.push(("allowInsecure", "1".to_string()));
            }
            extract_transport_query(&map, &mut params);
            let qs = build_query_string(&params);
            let q = if qs.is_empty() {
                String::new()
            } else {
                format!("?{qs}")
            };
            Some(format!(
                "trojan://{}@{hp}{q}#{frag}",
                encode_component(&password)
            ))
        }
        "hysteria2" | "hy2" => {
            let password = val_to_string(map.get("password")).unwrap_or_default();
            let mut params: Vec<(&str, String)> = Vec::new();
            if let Some(sni) = val_to_string(map.get("sni")).filter(|s| !s.is_empty()) {
                params.push(("sni", sni));
            }
            if let Some(alpn) = extract_alpn_csv(&map) {
                params.push(("alpn", alpn));
            }
            if let Some(obfs) = val_to_string(map.get("obfs")).filter(|s| !s.is_empty()) {
                params.push(("obfs", obfs));
                if let Some(obfs_pwd) =
                    val_to_string(map.get("obfs-password")).filter(|s| !s.is_empty())
                {
                    params.push(("obfs-password", obfs_pwd));
                }
            }
            if let Some(mport) = val_to_string(map.get("ports"))
                .or_else(|| val_to_string(map.get("mport")))
                .filter(|s| !s.is_empty())
            {
                params.push(("mport", mport));
            }
            if let Some(hop_iv) = val_to_u32(map.get("hop-interval")) {
                params.push(("hop-interval", hop_iv.to_string()));
            }
            if let Some(up) = val_to_string(map.get("up")).filter(|s| !s.is_empty()) {
                params.push(("upmbps", up));
            }
            if let Some(down) = val_to_string(map.get("down")).filter(|s| !s.is_empty()) {
                params.push(("downmbps", down));
            }
            if let Some(fp) = val_to_string(map.get("fingerprint")).filter(|s| !s.is_empty()) {
                params.push(("pinSHA256", fp));
            }
            if val_to_bool(map.get("skip-cert-verify")) == Some(true) {
                params.push(("insecure", "1".to_string()));
            }
            let qs = build_query_string(&params);
            let q = if qs.is_empty() {
                String::new()
            } else {
                format!("?{qs}")
            };
            Some(format!(
                "hysteria2://{}@{hp}{q}#{frag}",
                encode_component(&password)
            ))
        }
        "hysteria" => {
            let mut params: Vec<(&str, String)> = Vec::new();
            if let Some(proto) = val_to_string(map.get("protocol")).filter(|s| !s.is_empty()) {
                params.push(("protocol", proto));
            }
            if let Some(auth) = val_to_string(map.get("auth-str"))
                .or_else(|| val_to_string(map.get("auth_str")))
                .or_else(|| val_to_string(map.get("auth")))
                .filter(|s| !s.is_empty())
            {
                params.push(("auth", auth));
            }
            if let Some(sni) = val_to_string(map.get("sni")).filter(|s| !s.is_empty()) {
                params.push(("peer", sni));
            }
            if let Some(up) = val_to_string(map.get("up")).filter(|s| !s.is_empty()) {
                params.push(("upmbps", up));
            }
            if let Some(down) = val_to_string(map.get("down")).filter(|s| !s.is_empty()) {
                params.push(("downmbps", down));
            }
            if let Some(alpn) = extract_alpn_csv(&map) {
                params.push(("alpn", alpn));
            }
            if let Some(obfs) = val_to_string(map.get("obfs")).filter(|s| !s.is_empty()) {
                params.push(("obfs", obfs));
                if let Some(op) =
                    val_to_string(map.get("obfs-password")).filter(|s| !s.is_empty())
                {
                    params.push(("obfsParam", op));
                }
            }
            if val_to_bool(map.get("skip-cert-verify")) == Some(true) {
                params.push(("insecure", "1".to_string()));
            }
            let qs = build_query_string(&params);
            let q = if qs.is_empty() {
                String::new()
            } else {
                format!("?{qs}")
            };
            Some(format!("hysteria://{hp}{q}#{frag}"))
        }
        "tuic" => {
            let auth = if let Some(uuid) =
                val_to_string(map.get("uuid")).filter(|s| !s.trim().is_empty())
            {
                if let Some(pwd) =
                    val_to_string(map.get("password")).filter(|s| !s.is_empty())
                {
                    format!("{}:{}", encode_component(&uuid), encode_component(&pwd))
                } else {
                    encode_component(&uuid)
                }
            } else if let Some(tok) =
                val_to_string(map.get("token")).filter(|s| !s.trim().is_empty())
            {
                encode_component(&tok)
            } else {
                return None;
            };

            let mut params: Vec<(&str, String)> = Vec::new();
            if let Some(sni) = val_to_string(map.get("sni")).filter(|s| !s.is_empty()) {
                params.push(("sni", sni));
            }
            if let Some(alpn) = extract_alpn_csv(&map) {
                params.push(("alpn", alpn));
            }
            if let Some(cc) =
                val_to_string(map.get("congestion-controller")).filter(|s| !s.is_empty())
            {
                params.push(("congestion_control", cc));
            }
            if let Some(rm) =
                val_to_string(map.get("udp-relay-mode")).filter(|s| !s.is_empty())
            {
                params.push(("udp_relay_mode", rm));
            }
            if val_to_bool(map.get("disable-sni")) == Some(true) {
                params.push(("disable_sni", "1".to_string()));
            }
            if val_to_bool(map.get("reduce-rtt")) == Some(true) {
                params.push(("reduce_rtt", "1".to_string()));
            }
            if val_to_bool(map.get("skip-cert-verify")) == Some(true) {
                params.push(("allow_insecure", "1".to_string()));
            }
            let qs = build_query_string(&params);
            let q = if qs.is_empty() {
                String::new()
            } else {
                format!("?{qs}")
            };
            Some(format!("tuic://{auth}@{hp}{q}#{frag}"))
        }
        "anytls" => {
            let password = val_to_string(map.get("password")).unwrap_or_default();
            let mut params: Vec<(&str, String)> = Vec::new();
            if let Some(sni) = val_to_string(map.get("sni")).filter(|s| !s.is_empty()) {
                params.push(("sni", sni));
            }
            if let Some(fp) =
                val_to_string(map.get("client-fingerprint")).filter(|s| !s.is_empty())
            {
                params.push(("fp", fp));
            }
            if let Some(alpn) = extract_alpn_csv(&map) {
                params.push(("alpn", alpn));
            }
            if val_to_bool(map.get("skip-cert-verify")) == Some(true) {
                params.push(("insecure", "1".to_string()));
            }
            let qs = build_query_string(&params);
            let q = if qs.is_empty() {
                String::new()
            } else {
                format!("?{qs}")
            };
            Some(format!(
                "anytls://{}@{hp}{q}#{frag}",
                encode_component(&password)
            ))
        }
        "socks5" | "socks" => {
            let user_part = if let Some(u) =
                val_to_string(map.get("username")).filter(|s| !s.trim().is_empty())
            {
                if let Some(p) = val_to_string(map.get("password")).filter(|s| !s.is_empty()) {
                    format!("{}:{}@", encode_component(&u), encode_component(&p))
                } else {
                    format!("{}@", encode_component(&u))
                }
            } else {
                String::new()
            };
            Some(format!("socks5://{user_part}{hp}#{frag}"))
        }
        "http" | "https" => {
            let scheme = if ptype == "https" || val_to_bool(map.get("tls")) == Some(true) {
                "https"
            } else {
                "http"
            };
            let user_part = if let Some(u) =
                val_to_string(map.get("username")).filter(|s| !s.trim().is_empty())
            {
                if let Some(p) = val_to_string(map.get("password")).filter(|s| !s.is_empty()) {
                    format!("{}:{}@", encode_component(&u), encode_component(&p))
                } else {
                    format!("{}@", encode_component(&u))
                }
            } else {
                String::new()
            };
            Some(format!("{scheme}://{user_part}{hp}#{frag}"))
        }
        "wireguard" | "wg" => {
            let priv_key =
                val_to_string(map.get("private-key")).filter(|s| !s.trim().is_empty())?;
            let peer0 = map
                .get("peers")
                .and_then(|v| v.as_sequence())
                .and_then(|s| s.first())
                .and_then(value_to_map);
            let pub_key = val_to_string(map.get("public-key"))
                .or_else(|| peer0.as_ref().and_then(|p| val_to_string(p.get("public-key"))))
                .filter(|s| !s.trim().is_empty())?;

            let mut params: Vec<(&str, String)> = vec![("publickey", pub_key)];
            if let Some(psk) = val_to_string(map.get("pre-shared-key"))
                .or_else(|| peer0.as_ref().and_then(|p| val_to_string(p.get("pre-shared-key"))))
                .filter(|s| !s.is_empty())
            {
                params.push(("presharedkey", psk));
            }
            let mut addrs = Vec::new();
            if let Some(ip4) = val_to_string(map.get("ip")).filter(|s| !s.is_empty()) {
                addrs.push(ip4);
            }
            if let Some(ip6) = val_to_string(map.get("ipv6")).filter(|s| !s.is_empty()) {
                addrs.push(ip6);
            }
            if !addrs.is_empty() {
                params.push(("address", addrs.join(",")));
            }
            if let Some(mtu) = val_to_u32(map.get("mtu")) {
                params.push(("mtu", mtu.to_string()));
            }
            if let Some(res_val) = map.get("reserved") {
                match res_val {
                    Value::Sequence(seq) => {
                        let joined = seq
                            .iter()
                            .filter_map(|v| val_to_string(Some(v)))
                            .collect::<Vec<_>>()
                            .join(",");
                        if !joined.is_empty() {
                            params.push(("reserved", joined));
                        }
                    }
                    other => {
                        if let Some(s) = val_to_string(Some(other)).filter(|s| !s.is_empty()) {
                            params.push(("reserved", s));
                        }
                    }
                }
            }
            let qs = build_query_string(&params);
            Some(format!(
                "wireguard://{}@{hp}?{qs}#{frag}",
                encode_component(&priv_key)
            ))
        }
        _ => None,
    }
}

pub fn nodes_to_uri_list(nodes: &[ProxyNode]) -> Vec<String> {
    nodes.iter().filter_map(node_to_uri).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::yaml_codec::parse_map;

    #[test]
    fn parses_anytls_wireguard_hysteria_v1_ssr_ss_plugin_hy2_and_vless_xhttp() {
        let anytls = parse_uri(
            "anytls://secret@any.example.com:8443?sni=any.example.com&fp=chrome&alpn=h2,http/1.1&insecure=1#AnyTLS-01",
        )
        .unwrap();
        assert_eq!("anytls", anytls.proxy_type);
        assert_eq!(8443, anytls.port);
        let any_map = parse_map(&anytls.raw_yaml).unwrap();
        assert_eq!(Some("any.example.com".to_string()), val_to_string(any_map.get("sni")));
        assert_eq!(Some(true), val_to_bool(any_map.get("skip-cert-verify")));

        let wg = parse_uri(
            "wireguard://privKey%3D@wg.example.com:51820?publickey=pubKey%3D&address=10.0.0.2/32,fd00::2/128&mtu=1420&reserved=209,98,59#WG-01",
        )
        .unwrap();
        assert_eq!("wireguard", wg.proxy_type);
        assert_eq!(51820, wg.port);
        let wg_map = parse_map(&wg.raw_yaml).unwrap();
        assert_eq!(Some("10.0.0.2".to_string()), val_to_string(wg_map.get("ip")));
        assert_eq!(Some("fd00::2".to_string()), val_to_string(wg_map.get("ipv6")));
        assert_eq!(Some(1420), val_to_u32(wg_map.get("mtu")));

        let hy1 = parse_uri(
            "hysteria://hy1.example.com:443?protocol=udp&auth=myauth&peer=sni.hy1.com&upmbps=50&downmbps=100&obfs=xplus&obfsParam=opwd&insecure=1#HY1-01",
        )
        .unwrap();
        assert_eq!("hysteria", hy1.proxy_type);
        let hy1_map = parse_map(&hy1.raw_yaml).unwrap();
        assert_eq!(Some("myauth".to_string()), val_to_string(hy1_map.get("auth-str")));
        assert_eq!(Some("sni.hy1.com".to_string()), val_to_string(hy1_map.get("sni")));

        let ssr_inner = format!(
            "ssr.example.com:8388:auth_aes128_md5:aes-256-cfb:tls1.2_ticket_auth:{}/?obfsparam={}&protoparam={}&remarks={}",
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b"ssrpass"),
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b"cdn.example.com"),
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b"123:abc"),
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode("SSR节点".as_bytes()),
        );
        let ssr_uri = format!(
            "ssr://{}",
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(ssr_inner.as_bytes())
        );
        let ssr = parse_uri(&ssr_uri).unwrap();
        assert_eq!("ssr", ssr.proxy_type);
        assert_eq!("SSR节点", ssr.name);
        let ssr_map = parse_map(&ssr.raw_yaml).unwrap();
        assert_eq!(Some("ssrpass".to_string()), val_to_string(ssr_map.get("password")));
        assert_eq!(Some("cdn.example.com".to_string()), val_to_string(ssr_map.get("obfs-param")));

        let ss_cred = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b"aes-256-gcm:pwd");
        let ss = parse_uri(&format!(
            "ss://{ss_cred}@ss.example.com:8388/?plugin=obfs-local%3Bobfs%3Dtls%3Bobfs-host%3Dcdn.ss.com#SS-Obfs"
        ))
        .unwrap();
        let ss_map = parse_map(&ss.raw_yaml).unwrap();
        assert_eq!(Some("obfs".to_string()), val_to_string(ss_map.get("plugin")));
        let p_opts = value_to_map(ss_map.get("plugin-opts").unwrap()).unwrap();
        assert_eq!(Some("cdn.ss.com".to_string()), val_to_string(p_opts.get("host")));

        let hy2 = parse_uri(
            "hy2://pwd@hy2.example.com:8443?mport=20000-30000&upmbps=100&downmbps=300&pinSHA256=sha256pin#HY2-Hop",
        )
        .unwrap();
        let hy2_map = parse_map(&hy2.raw_yaml).unwrap();
        assert_eq!(Some("20000-30000".to_string()), val_to_string(hy2_map.get("ports")));
        assert_eq!(Some("sha256pin".to_string()), val_to_string(hy2_map.get("fingerprint")));

        let vless_xhttp = parse_uri(
            "vless://11111111-2222-3333-4444-555555555555@x.example.com:443?security=tls&type=xhttp&host=x.example.com&path=%2Fx&mode=auto&packetEncoding=xudp&encryption=mlkem768#VLESS-XHTTP",
        )
        .unwrap();
        let vx_map = parse_map(&vless_xhttp.raw_yaml).unwrap();
        assert_eq!(Some("xhttp".to_string()), val_to_string(vx_map.get("network")));
        assert_eq!(Some("xudp".to_string()), val_to_string(vx_map.get("packet-encoding")));
        assert_eq!(Some("mlkem768".to_string()), val_to_string(vx_map.get("encryption")));
    }

    #[test]
    fn node_to_uri_roundtrips_all_supported_protocols() {
        let uris = vec![
            "ss://YWVzLTI1Ni1nY206cHdk@1.2.3.4:8388?plugin=obfs-local%3Bobfs%3Dtls%3Bobfs-host%3Da.com#SS-Node",
            "trojan://tpwd@t.example.com:443?sni=t.example.com&fp=chrome&allowInsecure=1#Trojan-Node",
            "vless://11111111-2222-3333-4444-555555555555@v.example.com:443?encryption=none&security=tls&sni=v.example.com&type=xhttp&path=%2Fx&host=v.example.com#VLESS-Node",
            "hysteria2://hpwd@h2.example.com:8443?sni=h2.example.com&mport=10000-20000&insecure=1#HY2-Node",
            "hysteria://h1.example.com:443?protocol=udp&auth=h1auth&peer=h1.example.com&upmbps=50&downmbps=100#HY1-Node",
            "tuic://11111111-2222-3333-4444-555555555555:tpwd@tuic.example.com:8443?sni=tuic.example.com&congestion_control=bbr#TUIC-Node",
            "anytls://apwd@any.example.com:443?sni=any.example.com&fp=chrome#AnyTLS-Node",
            "socks5://u:p@198.51.100.5:1080#Socks-Node",
            "https://u:p@http.example.com:443#HTTPS-Node",
            "wireguard://cHJpdg%3D%3D@wg.example.com:51820?publickey=cHViPQ%3D%3D&address=10.0.0.2&mtu=1420#WG-Node",
        ];

        let parsed_nodes: Vec<ProxyNode> = uris.iter().map(|u| parse_uri(u).unwrap()).collect();
        let exported = nodes_to_uri_list(&parsed_nodes);
        assert_eq!(exported.len(), uris.len());

        for (orig, exp_uri) in parsed_nodes.iter().zip(exported.iter()) {
            let reparsed = parse_uri(exp_uri).expect("exported uri parses back cleanly");
            assert_eq!(orig.name, reparsed.name);
            assert_eq!(orig.proxy_type, reparsed.proxy_type);
            assert_eq!(orig.server, reparsed.server);
            assert_eq!(orig.port, reparsed.port);
        }
    }
}
