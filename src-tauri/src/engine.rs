use std::collections::{HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::sync::OnceLock;

use indexmap::IndexMap;
use regex::Regex;
use serde_yaml_ng::Value;

use crate::models::{
    new_short_id, now_millis, DonorSelection, GlobalPoolNode, NodeSource, NodeSubscription,
    ProfileMeta, ProxyGroupEntry, ProxyNode, RuleEntry, SplitProfile,
};
use crate::uri_parser;
use crate::yaml_codec::{
    dump_map, map_to_value, parse_all, parse_any, parse_map, str_key, val_to_bool, val_to_string,
    val_to_u16, val_to_u32, value_to_map, YamlMap,
};

const SPLIT_KEYS: &[&str] = &["proxies", "proxy-groups", "rules", "rule-providers"];
const BUILTIN_POLICIES: &[&str] = &["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE"];
const PROBE_GROUP_TYPES: &[&str] = &["url-test", "fallback", "load-balance", "smart"];

const STRICT_TOP_LEVEL_PROXY_KEYS: &[&str] = &[
    "name",
    "type",
    "uuid",
    "alterid",
    "cipher",
    "password",
    "udp",
    "sni",
    "servername",
    "client-fingerprint",
    "network",
    "flow",
    "dialer-proxy",
    "username",
    "tfo",
    "mptcp",
    "ip-version",
    "interface-name",
    "routing-mark",
    "plugin",
    "plugin-opts",
    "ws-opts",
    "grpc-opts",
    "h2-opts",
    "http-opts",
    "xhttp-opts",
    "splithttp-opts",
    "brutal-opts",
    "obfs-opts",
    "reality-opts",
    "smux",
    "ech-opts",
    "ss-opts",
    "obfs",
    "obfs-password",
    "up",
    "down",
    "auth",
    "auth-str",
    "auth_str",
    "ports",
    "mport",
    "hop-interval",
    "congestion-controller",
    "udp-relay-mode",
    "reduce-rtt",
    "disable-sni",
    "alpn",
    "private-key",
    "peers",
    "ip",
    "ipv6",
    "mtu",
    "token",
    "protocol-param",
    "obfs-param",
    "encryption",
    "packet-encoding",
    "xudp",
];

const EXTRA_KNOWN_COLON_KEYS: &[&str] = &[
    "server",
    "port",
    "tls",
    "skip-cert-verify",
    "fingerprint",
    "path",
    "host",
    "public-key",
    "short-id",
    "grpc-service-name",
    "mode",
];

fn is_known_colon_key(key_lower: &str) -> bool {
    STRICT_TOP_LEVEL_PROXY_KEYS.contains(&key_lower) || EXTRA_KNOWN_COLON_KEYS.contains(&key_lower)
}

fn fnv1a_mix64(domain_tag: &[u8], text: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in domain_tag.iter().chain(text.as_bytes().iter()) {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h = (h ^ (h >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    h = (h ^ (h >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    h ^ (h >> 31)
}

pub fn deterministic_node_id(name: &str) -> String {
    format!("n_{:016x}", fnv1a_mix64(b"configbox:node:", name.trim()))
}

pub fn deterministic_group_id(name: &str) -> String {
    format!("g_{:016x}", fnv1a_mix64(b"configbox:group:", name.trim()))
}

fn yaml_key_value_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^([A-Za-z0-9_.-]+)\s*:(.*)$").expect("valid regex"))
}

fn yaml_fullwidth_colon_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)：(.*)$").expect("valid regex")
    })
}

fn yaml_tight_colon_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+):([^\s/].*)$").expect("valid regex")
    })
}

fn yaml_list_key_or_flow_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^\s*-\s+(?:([A-Za-z0-9_.-]+)\s*:|\{)").expect("valid regex")
    })
}

pub fn create_blank_profile(name: &str, with_starter: bool) -> SplitProfile {
    let groups = if with_starter {
        vec![build_proxy_group(
            None,
            "🚀 节点选择",
            "select",
            vec!["DIRECT".to_string()],
            None,
            None,
            None,
            true,
        )]
    } else {
        Vec::new()
    };

    let rules = if with_starter {
        vec![
            RuleEntry::new("GEOIP", "LAN", "DIRECT", true),
            RuleEntry::new("GEOIP", "CN", "DIRECT", false),
            RuleEntry::new("MATCH", "", "🚀 节点选择", false),
        ]
    } else {
        Vec::new()
    };

    let clean_name = name.trim();
    let now = now_millis();
    let meta = ProfileMeta {
        id: new_short_id(),
        name: if clean_name.is_empty() {
            "自建配置".to_string()
        } else {
            clean_name.to_string()
        },
        subscription_url: String::new(),
        alias: String::new(),
        created_at: now,
        updated_at: now,
        node_count: 0,
        group_count: groups.len(),
        rule_count: rules.len(),
        relay_bound_count: 0,
        subscription_count: 0,
        is_composed: false,
        base_profile_name: String::new(),
        subscription_userinfo: String::new(),
    };

    SplitProfile {
        meta,
        base_config_yaml: default_base_yaml(),
        proxies: Vec::new(),
        proxy_groups: groups,
        rules,
        rule_providers_yaml: String::new(),
        node_subscriptions: Vec::new(),
    }
}

pub fn split_config(
    raw_yaml: &str,
    profile_name: &str,
    sub_url: &str,
) -> Result<SplitProfile, String> {
    let cleaned = raw_yaml.trim_start_matches('\u{FEFF}').trim();
    if cleaned.is_empty() {
        let fallback_name = if profile_name.trim().is_empty() {
            "空白配置"
        } else {
            profile_name.trim()
        };
        return Ok(create_blank_profile(fallback_name, false));
    }

    let parsed_map = parse_map(cleaned).ok().filter(|m| !m.is_empty());

    let looks_like_single_proxy_map = parsed_map.as_ref().is_some_and(|m| {
        !m.contains_key("proxies")
            && !m.contains_key("proxy-groups")
            && !m.contains_key("rules")
            && !m.contains_key("rule-providers")
            && m.contains_key("type")
            && m.contains_key("server")
    });

    if let Some(root) = parsed_map {
        if !looks_like_single_proxy_map
            && (root.contains_key("proxies")
                || root.contains_key("proxy-groups")
                || root.contains_key("rules")
                || root.contains_key("rule-providers")
                || !uri_parser::looks_like_uri_list(cleaned))
        {
            return Ok(split_clash_map(&root, profile_name, sub_url));
        }
    }

    let parsed_nodes = match parse_subscription_nodes(cleaned, None, "") {
        Ok((nodes, _)) => nodes,
        Err(_) => parse_nodes_from_yaml(cleaned, NodeSource::Custom, None)?,
    };

    let proxies = deduplicate_nodes(&parsed_nodes);
    let node_names: Vec<String> = proxies.iter().map(|n| n.name.clone()).collect();

    let auto_group = build_proxy_group(
        None,
        "♻️ 自动测速",
        "url-test",
        node_names.clone(),
        None,
        None,
        None,
        true,
    );
    let mut select_members = Vec::with_capacity(node_names.len() + 2);
    select_members.push("♻️ 自动测速".to_string());
    select_members.extend(node_names);
    select_members.push("DIRECT".to_string());
    let select_group = build_proxy_group(
        None,
        "🚀 节点选择",
        "select",
        select_members,
        None,
        None,
        None,
        true,
    );

    let groups = vec![select_group, auto_group];
    let rules = vec![
        RuleEntry::new("GEOIP", "LAN", "DIRECT", true),
        RuleEntry::new("GEOIP", "CN", "DIRECT", false),
        RuleEntry::new("MATCH", "", "🚀 节点选择", false),
    ];

    let now = now_millis();
    let clean_name = profile_name.trim();
    let meta = ProfileMeta {
        id: new_short_id(),
        name: if clean_name.is_empty() {
            "订阅配置".to_string()
        } else {
            clean_name.to_string()
        },
        subscription_url: sub_url.trim().to_string(),
        alias: String::new(),
        created_at: now,
        updated_at: now,
        node_count: proxies.len(),
        group_count: groups.len(),
        rule_count: rules.len(),
        relay_bound_count: count_relay_bound(&proxies),
        subscription_count: 0,
        is_composed: false,
        base_profile_name: String::new(),
        subscription_userinfo: String::new(),
    };

    Ok(SplitProfile {
        meta,
        base_config_yaml: default_base_yaml(),
        proxies,
        proxy_groups: groups,
        rules,
        rule_providers_yaml: String::new(),
        node_subscriptions: Vec::new(),
    })
}

fn split_clash_map(root: &YamlMap, profile_name: &str, sub_url: &str) -> SplitProfile {
    let mut base_map: YamlMap = IndexMap::new();
    for (k, v) in root {
        if !SPLIT_KEYS.contains(&k.as_str()) {
            base_map.insert(k.clone(), v.clone());
        }
    }
    let base_yaml = if base_map.is_empty() {
        default_base_yaml()
    } else {
        dump_map(&base_map)
    };

    let mut parsed_proxies = Vec::new();
    if let Some(Value::Sequence(raw_proxies)) = root.get("proxies") {
        for item in raw_proxies {
            if let Some(map) = value_to_map(item) {
                if let Some(node) = map_to_proxy_node(&map, NodeSource::Subscription, None) {
                    parsed_proxies.push(node);
                }
            }
        }
    }
    let proxies = deduplicate_nodes(&parsed_proxies);

    let mut groups = Vec::new();
    if let Some(Value::Sequence(raw_groups)) = root.get("proxy-groups") {
        for item in raw_groups {
            if let Some(map) = value_to_map(item) {
                if let Some(group) = map_to_proxy_group(&map) {
                    groups.push(group);
                }
            }
        }
    }

    let mut rules = Vec::new();
    if let Some(Value::Sequence(raw_rules)) = root.get("rules") {
        for item in raw_rules {
            if let Some(s) = val_to_string(Some(item)) {
                let line = s.trim();
                if !line.is_empty() {
                    rules.push(parse_rule_line(line));
                }
            }
        }
    }

    let rule_providers_yaml = root
        .get("rule-providers")
        .and_then(value_to_map)
        .filter(|m| !m.is_empty())
        .map(|m| dump_map(&m))
        .unwrap_or_default();

    let now = now_millis();
    let clean_name = profile_name.trim();
    let meta = ProfileMeta {
        id: new_short_id(),
        name: if clean_name.is_empty() {
            "未命名配置".to_string()
        } else {
            clean_name.to_string()
        },
        subscription_url: sub_url.trim().to_string(),
        alias: String::new(),
        created_at: now,
        updated_at: now,
        node_count: proxies.len(),
        group_count: groups.len(),
        rule_count: rules.len(),
        relay_bound_count: count_relay_bound(&proxies),
        subscription_count: 0,
        is_composed: false,
        base_profile_name: String::new(),
        subscription_userinfo: String::new(),
    };

    SplitProfile {
        meta,
        base_config_yaml: base_yaml,
        proxies,
        proxy_groups: groups,
        rules,
        rule_providers_yaml,
        node_subscriptions: Vec::new(),
    }
}

pub fn parse_subscription_nodes(
    raw: &str,
    sub_id: Option<&str>,
    prefix: &str,
) -> Result<(Vec<ProxyNode>, usize), String> {
    let cleaned = raw.trim_start_matches('\u{FEFF}').trim();
    if cleaned.is_empty() {
        return Err("订阅内容为空".to_string());
    }

    // 1. Clash / Mihomo YAML with `proxies:`
    if let Some(yaml_nodes) = extract_nodes_from_clash_yaml(cleaned, sub_id) {
        if yaml_nodes.is_empty() {
            return Err("订阅 YAML 中未找到任何有效节点".to_string());
        }
        let prefixed = apply_prefix_and_sub_tag(&yaml_nodes, sub_id, prefix);
        return Ok((deduplicate_nodes(&prefixed), 0));
    }

    // 2. Plaintext newline-separated proxy URIs
    if uri_parser::looks_like_uri_list(cleaned) {
        let (parsed, skipped) = uri_parser::parse_batch_lenient(cleaned);
        if !parsed.is_empty() {
            let tagged = apply_prefix_and_sub_tag(&parsed, sub_id, prefix);
            return Ok((deduplicate_nodes(&tagged), skipped));
        }
    }

    // 3. Base64-decoded payload (Clash YAML or URI list)
    let decoded = uri_parser::try_decode_base64_subscription(cleaned);
    if let Some(ref dec_text) = decoded {
        if let Some(dec_yaml_nodes) = extract_nodes_from_clash_yaml(dec_text, sub_id) {
            if !dec_yaml_nodes.is_empty() {
                let prefixed = apply_prefix_and_sub_tag(&dec_yaml_nodes, sub_id, prefix);
                return Ok((deduplicate_nodes(&prefixed), 0));
            }
        }
        if uri_parser::looks_like_uri_list(dec_text) {
            let (parsed, skipped) = uri_parser::parse_batch_lenient(dec_text);
            if !parsed.is_empty() {
                let tagged = apply_prefix_and_sub_tag(&parsed, sub_id, prefix);
                return Ok((deduplicate_nodes(&tagged), skipped));
            }
        }
    }

    // 4. Lenient YAML node list / single node YAML
    if let Ok(lenient_raw) = parse_nodes_from_yaml(cleaned, NodeSource::Subscription, sub_id) {
        if !lenient_raw.is_empty() {
            let prefixed = apply_prefix_and_sub_tag(&lenient_raw, sub_id, prefix);
            return Ok((deduplicate_nodes(&prefixed), 0));
        }
    }
    if let Some(ref dec_text) = decoded {
        if let Ok(lenient_dec) = parse_nodes_from_yaml(dec_text, NodeSource::Subscription, sub_id) {
            if !lenient_dec.is_empty() {
                let prefixed = apply_prefix_and_sub_tag(&lenient_dec, sub_id, prefix);
                return Ok((deduplicate_nodes(&prefixed), 0));
            }
        }
    }

    Err("无法识别订阅格式（支持 Clash YAML、Base64 节点订阅及纯文本 URI 列表）".to_string())
}

fn extract_nodes_from_clash_yaml(text: &str, sub_id: Option<&str>) -> Option<Vec<ProxyNode>> {
    let map = parse_map(text).ok()?;
    let Value::Sequence(raw_proxies) = map.get("proxies")? else {
        return None;
    };
    let mut nodes = Vec::new();
    for item in raw_proxies {
        if let Some(proxy_map) = value_to_map(item) {
            if let Some(node) = map_to_proxy_node(&proxy_map, NodeSource::Subscription, sub_id) {
                nodes.push(node);
            }
        }
    }
    Some(nodes)
}

fn apply_prefix_and_sub_tag(
    nodes: &[ProxyNode],
    sub_id: Option<&str>,
    name_prefix: &str,
) -> Vec<ProxyNode> {
    let clean_prefix = if name_prefix.trim().is_empty() {
        ""
    } else {
        name_prefix.trim_start()
    };
    nodes
        .iter()
        .map(|node| {
            let target_name = if !clean_prefix.is_empty() && !node.name.starts_with(clean_prefix) {
                format!("{clean_prefix}{}", node.name)
            } else {
                node.name.clone()
            };
            let mut tagged = node.clone();
            tagged.source = NodeSource::Subscription;
            tagged.subscription_id = sub_id.map(|s| s.to_string());
            if target_name != tagged.name {
                update_node_basic_fields(
                    &tagged,
                    &target_name,
                    &tagged.server,
                    tagged.port,
                    tagged.udp,
                    tagged.dialer_proxy.clone(),
                )
            } else {
                tagged.id = deterministic_node_id(&tagged.name);
                tagged
            }
        })
        .collect()
}

pub fn refresh_subscription_nodes(
    existing: &SplitProfile,
    fresh_raw: &str,
) -> Result<SplitProfile, String> {
    let (parsed_nodes, _) = parse_subscription_nodes(fresh_raw, None, "")?;

    let saved_dialer_by_name: HashMap<String, String> = existing
        .proxies
        .iter()
        .filter_map(|n| {
            let d = n.dialer_proxy.as_deref()?.trim();
            if d.is_empty() {
                None
            } else {
                Some((n.name.clone(), d.to_string()))
            }
        })
        .collect();

    let preserved_other_nodes: Vec<ProxyNode> = existing
        .proxies
        .iter()
        .filter(|n| n.source == NodeSource::Custom || n.subscription_id.is_some())
        .cloned()
        .collect();

    let mut reserved_names: HashSet<String> = preserved_other_nodes
        .iter()
        .map(|n| n.name.clone())
        .collect();

    let mut refreshed_primary = Vec::with_capacity(parsed_nodes.len());
    for candidate in &parsed_nodes {
        let unique = ensure_unique_node_name(candidate, &reserved_names);
        reserved_names.insert(unique.name.clone());
        let final_node = if let Some(saved_dialer) = saved_dialer_by_name.get(&unique.name) {
            if !saved_dialer.is_empty() && saved_dialer != &unique.name {
                update_node_basic_fields(
                    &unique,
                    &unique.name,
                    &unique.server,
                    unique.port,
                    unique.udp,
                    Some(saved_dialer.clone()),
                )
            } else {
                unique
            }
        } else {
            unique
        };
        refreshed_primary.push(final_node);
    }

    let existing_order: HashMap<&str, usize> = existing
        .proxies
        .iter()
        .enumerate()
        .map(|(idx, n)| (n.name.as_str(), idx))
        .collect();

    let mut merged: Vec<ProxyNode> = Vec::with_capacity(
        refreshed_primary.len() + preserved_other_nodes.len(),
    );
    merged.extend(refreshed_primary);
    merged.extend(preserved_other_nodes);
    merged.sort_by_key(|n| existing_order.get(n.name.as_str()).copied().unwrap_or(usize::MAX));

    let mut updated = existing.clone();
    updated.meta.updated_at = now_millis();
    updated.meta.node_count = merged.len();
    updated.meta.group_count = updated.proxy_groups.len();
    updated.meta.rule_count = updated.rules.len();
    updated.meta.relay_bound_count = count_relay_bound(&merged);
    updated.meta.subscription_count = updated.node_subscriptions.len();
    updated.proxies = merged;
    Ok(updated)
}

pub fn apply_node_subscription(
    existing: &SplitProfile,
    sub: &NodeSubscription,
    raw_content: &str,
) -> Result<(SplitProfile, usize, usize, usize), String> {
    let effective_id = if sub.id.trim().is_empty() {
        new_short_id()
    } else {
        sub.id.trim().to_string()
    };

    let (parsed_nodes, _skipped) =
        parse_subscription_nodes(raw_content, Some(&effective_id), &sub.name_prefix)?;

    let old_sub_nodes: Vec<&ProxyNode> = existing
        .proxies
        .iter()
        .filter(|n| n.subscription_id.as_deref() == Some(effective_id.as_str()))
        .collect();
    let old_sub_names: HashSet<String> = old_sub_nodes.iter().map(|n| n.name.clone()).collect();
    let saved_dialer_by_name: HashMap<String, String> = old_sub_nodes
        .iter()
        .filter_map(|n| {
            let d = n.dialer_proxy.as_deref()?.trim();
            if d.is_empty() {
                None
            } else {
                Some((n.name.clone(), d.to_string()))
            }
        })
        .collect();

    let other_nodes: Vec<ProxyNode> = existing
        .proxies
        .iter()
        .filter(|n| n.subscription_id.as_deref() != Some(effective_id.as_str()))
        .cloned()
        .collect();
    let mut reserved_names: HashSet<String> =
        other_nodes.iter().map(|n| n.name.clone()).collect();

    let mut synced_sub_nodes = Vec::with_capacity(parsed_nodes.len());
    for candidate in &parsed_nodes {
        let unique = ensure_unique_node_name(candidate, &reserved_names);
        reserved_names.insert(unique.name.clone());
        let final_node = if let Some(saved_dialer) = saved_dialer_by_name.get(&unique.name) {
            if !saved_dialer.is_empty() && saved_dialer != &unique.name {
                update_node_basic_fields(
                    &unique,
                    &unique.name,
                    &unique.server,
                    unique.port,
                    unique.udp,
                    Some(saved_dialer.clone()),
                )
            } else {
                unique
            }
        } else {
            unique
        };
        synced_sub_nodes.push(final_node);
    }

    let new_sub_names: HashSet<String> =
        synced_sub_nodes.iter().map(|n| n.name.clone()).collect();
    let removed_names: HashSet<String> = old_sub_names
        .difference(&new_sub_names)
        .cloned()
        .collect();
    let added_count = new_sub_names.difference(&old_sub_names).count();
    let removed_count = removed_names.len();
    let total_count = synced_sub_nodes.len();

    let existing_order: HashMap<&str, usize> = existing
        .proxies
        .iter()
        .enumerate()
        .map(|(idx, n)| (n.name.as_str(), idx))
        .collect();

    let cleaned_other_nodes: Vec<ProxyNode> = if removed_names.is_empty() {
        other_nodes
    } else {
        other_nodes
            .into_iter()
            .map(|n| {
                if n.dialer_proxy
                    .as_deref()
                    .is_some_and(|d| removed_names.contains(d))
                {
                    update_node_basic_fields(&n, &n.name, &n.server, n.port, n.udp, None)
                } else {
                    n
                }
            })
            .collect()
    };

    let synced_ordered_names: Vec<String> =
        synced_sub_nodes.iter().map(|n| n.name.clone()).collect();

    let mut merged_nodes =
        Vec::with_capacity(cleaned_other_nodes.len() + synced_sub_nodes.len());
    merged_nodes.extend(cleaned_other_nodes);
    merged_nodes.extend(synced_sub_nodes);
    merged_nodes.sort_by_key(|n| existing_order.get(n.name.as_str()).copied().unwrap_or(usize::MAX));

    let target_groups: HashSet<&str> = sub.auto_add_to_groups.iter().map(String::as_str).collect();
    let updated_groups: Vec<ProxyGroupEntry> = existing
        .proxy_groups
        .iter()
        .map(|group| {
            let mut members = group.proxies.clone();
            let mut changed = false;
            if !removed_names.is_empty() && members.iter().any(|m| removed_names.contains(m)) {
                members.retain(|m| !removed_names.contains(m));
                changed = true;
            }
            if target_groups.contains(group.name.as_str()) {
                let existing_member_set: HashSet<String> = members.iter().cloned().collect();
                let to_append: Vec<String> = synced_ordered_names
                    .iter()
                    .filter(|n| !existing_member_set.contains(*n))
                    .cloned()
                    .collect();
                if !to_append.is_empty() {
                    members.extend(to_append);
                    changed = true;
                }
            }
            if changed {
                build_proxy_group(
                    Some(group.id.clone()),
                    &group.name,
                    &group.group_type,
                    members,
                    group.url.clone(),
                    group.interval,
                    Some(&group.raw_yaml),
                    group.enabled,
                )
            } else {
                group.clone()
            }
        })
        .collect();

    let now = now_millis();
    let updated_sub = NodeSubscription {
        id: effective_id.clone(),
        name: if sub.name.trim().is_empty() {
            "节点订阅".to_string()
        } else {
            sub.name.trim().to_string()
        },
        url: sub.url.trim().to_string(),
        name_prefix: if sub.name_prefix.trim().is_empty() {
            String::new()
        } else {
            sub.name_prefix.trim_start().to_string()
        },
        auto_add_to_groups: sub.auto_add_to_groups.clone(),
        last_updated_at: now,
        node_count: total_count,
        userinfo: sub.userinfo.clone(),
    };

    let sub_exists = existing
        .node_subscriptions
        .iter()
        .any(|s| s.id == effective_id);
    let updated_subs = if sub_exists {
        existing
            .node_subscriptions
            .iter()
            .map(|s| {
                if s.id == effective_id {
                    updated_sub.clone()
                } else {
                    s.clone()
                }
            })
            .collect()
    } else {
        let mut list = Vec::with_capacity(existing.node_subscriptions.len() + 1);
        list.push(updated_sub);
        list.extend(existing.node_subscriptions.iter().cloned());
        list
    };

    let mut updated_profile = existing.clone();
    updated_profile.meta.updated_at = now;
    updated_profile.meta.node_count = merged_nodes.len();
    updated_profile.meta.group_count = updated_groups.len();
    updated_profile.meta.rule_count = updated_profile.rules.len();
    updated_profile.meta.relay_bound_count = count_relay_bound(&merged_nodes);
    updated_profile.meta.subscription_count = updated_subs.len();
    updated_profile.proxies = merged_nodes;
    updated_profile.proxy_groups = updated_groups;
    updated_profile.node_subscriptions = updated_subs;

    Ok((updated_profile, total_count, added_count, removed_count))
}

pub fn remove_node_subscription(
    existing: &SplitProfile,
    sub_id: &str,
    remove_nodes: bool,
) -> SplitProfile {
    let remaining_subs: Vec<NodeSubscription> = existing
        .node_subscriptions
        .iter()
        .filter(|s| s.id != sub_id)
        .cloned()
        .collect();

    let removed_names: HashSet<String> = if remove_nodes {
        existing
            .proxies
            .iter()
            .filter(|n| n.subscription_id.as_deref() == Some(sub_id))
            .map(|n| n.name.clone())
            .collect()
    } else {
        HashSet::new()
    };

    let updated_nodes: Vec<ProxyNode> = if remove_nodes {
        existing
            .proxies
            .iter()
            .filter(|n| n.subscription_id.as_deref() != Some(sub_id))
            .map(|n| {
                if n.dialer_proxy
                    .as_deref()
                    .is_some_and(|d| removed_names.contains(d))
                {
                    update_node_basic_fields(n, &n.name, &n.server, n.port, n.udp, None)
                } else {
                    n.clone()
                }
            })
            .collect()
    } else {
        existing
            .proxies
            .iter()
            .map(|n| {
                if n.subscription_id.as_deref() == Some(sub_id) {
                    let mut converted = n.clone();
                    converted.source = NodeSource::Custom;
                    converted.subscription_id = None;
                    converted
                } else {
                    n.clone()
                }
            })
            .collect()
    };

    let updated_groups: Vec<ProxyGroupEntry> = if removed_names.is_empty() {
        existing.proxy_groups.clone()
    } else {
        existing
            .proxy_groups
            .iter()
            .map(|group| {
                if group.proxies.iter().any(|m| removed_names.contains(m)) {
                    let filtered: Vec<String> = group
                        .proxies
                        .iter()
                        .filter(|m| !removed_names.contains(*m))
                        .cloned()
                        .collect();
                    build_proxy_group(
                        Some(group.id.clone()),
                        &group.name,
                        &group.group_type,
                        filtered,
                        group.url.clone(),
                        group.interval,
                        Some(&group.raw_yaml),
                        group.enabled,
                    )
                } else {
                    group.clone()
                }
            })
            .collect()
    };

    let mut updated = existing.clone();
    updated.meta.updated_at = now_millis();
    updated.meta.node_count = updated_nodes.len();
    updated.meta.group_count = updated_groups.len();
    updated.meta.rule_count = updated.rules.len();
    updated.meta.relay_bound_count = count_relay_bound(&updated_nodes);
    updated.meta.subscription_count = remaining_subs.len();
    updated.proxies = updated_nodes;
    updated.proxy_groups = updated_groups;
    updated.node_subscriptions = remaining_subs;
    updated
}

pub fn compile_config(profile: &SplitProfile) -> String {
    let mut output: YamlMap = parse_map(&profile.base_config_yaml).unwrap_or_default();

    let enabled_groups: Vec<&ProxyGroupEntry> =
        profile.proxy_groups.iter().filter(|g| g.enabled).collect();
    let enabled_group_names: HashSet<&str> =
        enabled_groups.iter().map(|g| g.name.as_str()).collect();
    let disabled_group_names: HashSet<&str> = profile
        .proxy_groups
        .iter()
        .filter(|g| !g.enabled)
        .map(|g| g.name.as_str())
        .collect();

    let unique_nodes = deduplicate_nodes(&profile.proxies);
    let mut compiled_proxies: Vec<Value> = Vec::with_capacity(unique_nodes.len());
    let mut valid_node_names: HashSet<String> =
        BUILTIN_POLICIES.iter().map(|&s| s.to_string()).collect();

    for node in &unique_nodes {
        let mut map = parse_map(&node.raw_yaml).unwrap_or_default();
        map.insert("name".into(), Value::String(node.name.clone()));
        map.insert("type".into(), Value::String(node.proxy_type.clone()));
        map.insert("server".into(), Value::String(node.server.clone()));
        map.insert("port".into(), Value::Number(node.port.into()));
        map.insert("udp".into(), Value::Bool(node.udp));

        let valid_dialer = node
            .dialer_proxy
            .as_deref()
            .map(str::trim)
            .filter(|d| !d.is_empty() && *d != node.name && !disabled_group_names.contains(d));

        if let Some(dialer) = valid_dialer {
            map.insert("dialer-proxy".into(), Value::String(dialer.to_string()));
        } else {
            map.shift_remove("dialer-proxy");
        }
        map.shift_remove("originalDomain");
        map.shift_remove("original_domain");
        map.shift_remove("original-domain");

        compiled_proxies.push(map_to_value(&map));
        valid_node_names.insert(node.name.clone());
    }
    output.insert("proxies".into(), Value::Sequence(compiled_proxies));

    let mut compiled_groups: Vec<Value> = Vec::with_capacity(enabled_groups.len());
    for group in &enabled_groups {
        let mut map = parse_map(&group.raw_yaml).unwrap_or_default();
        map.insert("name".into(), Value::String(group.name.clone()));
        map.insert("type".into(), Value::String(group.group_type.clone()));

        let has_dynamic = has_dynamic_group_members(&map);
        let filtered_members = distinct_strings(group.proxies.iter().filter(|m| {
            let s = m.as_str();
            valid_node_names.contains(s) || (enabled_group_names.contains(s) && s != group.name)
        }));

        if !filtered_members.is_empty() {
            map.insert(
                "proxies".into(),
                Value::Sequence(filtered_members.into_iter().map(Value::String).collect()),
            );
        } else if !has_dynamic {
            map.insert(
                "proxies".into(),
                Value::Sequence(vec![Value::String("DIRECT".to_string())]),
            );
        } else {
            map.shift_remove("proxies");
        }

        if PROBE_GROUP_TYPES.contains(&group.group_type.as_str()) {
            let probe_url = group
                .url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("https://www.gstatic.com/generate_204");
            let probe_interval = group.interval.unwrap_or(300).max(60);
            map.insert("url".into(), Value::String(probe_url.to_string()));
            map.insert("interval".into(), Value::Number(probe_interval.into()));
        } else {
            map.shift_remove("url");
            map.shift_remove("interval");
        }

        compiled_groups.push(map_to_value(&map));
    }
    output.insert("proxy-groups".into(), Value::Sequence(compiled_groups));

    if !profile.rule_providers_yaml.trim().is_empty() {
        if let Ok(providers_map) = parse_map(&profile.rule_providers_yaml) {
            if !providers_map.is_empty() {
                output.insert("rule-providers".into(), map_to_value(&providers_map));
            }
        }
    }

    let has_proxy_providers = output.contains_key("proxy-providers");
    let mut valid_rule_targets: HashSet<&str> = enabled_group_names.clone();
    for name in &valid_node_names {
        valid_rule_targets.insert(name.as_str());
    }
    valid_rule_targets.insert("GLOBAL");

    let fallback_target = enabled_groups
        .first()
        .map(|g| g.name.as_str())
        .unwrap_or("DIRECT");

    let compiled_rules: Vec<Value> = profile
        .rules
        .iter()
        .filter(|r| r.enabled)
        .filter_map(|rule| {
            let target = rule.target.trim();
            let is_disabled_target = disabled_group_names.contains(target);
            let is_broken_target = !has_proxy_providers
                && !rule.rule_type.eq_ignore_ascii_case("SUB-RULE")
                && !target.is_empty()
                && !valid_rule_targets.contains(target);

            if is_disabled_target || is_broken_target {
                if rule.rule_type.eq_ignore_ascii_case("MATCH") {
                    let mut fixed = rule.clone();
                    fixed.target = fallback_target.to_string();
                    Some(Value::String(fixed.to_clash_rule_string()))
                } else {
                    None
                }
            } else {
                Some(Value::String(rule.to_clash_rule_string()))
            }
        })
        .collect();

    output.insert("rules".into(), Value::Sequence(compiled_rules));
    dump_map(&output)
}

#[allow(clippy::too_many_arguments)]
pub fn build_proxy_group(
    id: Option<String>,
    name: &str,
    group_type: &str,
    proxies: Vec<String>,
    url: Option<String>,
    interval: Option<u32>,
    existing_raw_yaml: Option<&str>,
    enabled: bool,
) -> ProxyGroupEntry {
    let _ = id;
    let clean_name = name.trim().to_string();
    let effective_id = deterministic_group_id(&clean_name);
    let clean_type = {
        let t = group_type.trim();
        if t.is_empty() {
            "select".to_string()
        } else {
            t.to_string()
        }
    };

    let mut map: YamlMap = existing_raw_yaml
        .filter(|s| !s.trim().is_empty())
        .and_then(|s| parse_map(s).ok())
        .unwrap_or_default();

    let has_dynamic = has_dynamic_group_members(&map);
    let distinct_proxies = distinct_strings(proxies.iter());
    let clean_proxies = if distinct_proxies.is_empty() && !has_dynamic {
        vec!["DIRECT".to_string()]
    } else {
        distinct_proxies
    };

    map.insert("name".into(), Value::String(clean_name.clone()));
    map.insert("type".into(), Value::String(clean_type.clone()));
    if !clean_proxies.is_empty() {
        map.insert(
            "proxies".into(),
            Value::Sequence(clean_proxies.iter().cloned().map(Value::String).collect()),
        );
    } else {
        map.shift_remove("proxies");
    }

    let is_probe = PROBE_GROUP_TYPES.contains(&clean_type.as_str());
    let effective_url = if is_probe {
        Some(
            url.as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("https://www.gstatic.com/generate_204")
                .to_string(),
        )
    } else {
        None
    };
    let effective_interval = if is_probe {
        Some(interval.unwrap_or(300).max(60))
    } else {
        None
    };

    if let Some(ref u) = effective_url {
        map.insert("url".into(), Value::String(u.clone()));
    } else {
        map.shift_remove("url");
    }
    if let Some(iv) = effective_interval {
        map.insert("interval".into(), Value::Number(iv.into()));
    } else {
        map.shift_remove("interval");
    }

    ProxyGroupEntry {
        id: effective_id,
        name: clean_name,
        group_type: clean_type,
        proxies: clean_proxies,
        url: effective_url,
        interval: effective_interval,
        raw_yaml: dump_map(&map),
        enabled,
    }
}

pub fn update_node_basic_fields(
    node: &ProxyNode,
    name: &str,
    server: &str,
    port: u16,
    udp: bool,
    dialer_proxy: Option<String>,
) -> ProxyNode {
    let clean_name = name.trim().to_string();
    let clean_server = server.trim().to_string();
    let safe_dialer = dialer_proxy
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty() && d != &clean_name);

    let mut map = parse_map(&node.raw_yaml).unwrap_or_default();
    map.insert("name".into(), Value::String(clean_name.clone()));
    if !node.proxy_type.trim().is_empty() && !map.contains_key("type") {
        map.insert("type".into(), Value::String(node.proxy_type.clone()));
    }
    map.insert("server".into(), Value::String(clean_server.clone()));
    map.insert("port".into(), Value::Number(port.into()));
    map.insert("udp".into(), Value::Bool(udp));

    if let Some(ref dialer) = safe_dialer {
        map.insert("dialer-proxy".into(), Value::String(dialer.clone()));
    } else {
        map.shift_remove("dialer-proxy");
    }

    let mut updated = node.clone();
    updated.id = deterministic_node_id(&clean_name);
    updated.name = clean_name;
    updated.original_domain = if is_ip_address(&clean_server) {
        clean_non_ip_domain(node.original_domain.as_deref())
    } else {
        None
    };
    updated.server = clean_server;
    updated.port = port;
    updated.udp = udp;
    updated.dialer_proxy = safe_dialer;
    updated.raw_yaml = dump_map(&map);
    updated
}

pub fn apply_dialer_proxy(
    nodes: &[ProxyNode],
    exit_ids: &HashSet<String>,
    entry_proxy: Option<&str>,
) -> Vec<ProxyNode> {
    let clean_entry = entry_proxy.map(str::trim).filter(|s| !s.is_empty());
    nodes
        .iter()
        .map(|node| {
            if exit_ids.contains(&node.id) || exit_ids.contains(&node.name) {
                let safe_entry = clean_entry
                    .filter(|&e| e != node.name)
                    .map(|e| e.to_string());
                update_node_basic_fields(
                    node,
                    &node.name,
                    &node.server,
                    node.port,
                    node.udp,
                    safe_entry,
                )
            } else {
                node.clone()
            }
        })
        .collect()
}

pub fn ensure_unique_node_name(
    candidate: &ProxyNode,
    existing_names: &HashSet<String>,
) -> ProxyNode {
    let base_name = candidate.name.trim();
    if !base_name.is_empty() && !existing_names.contains(base_name) {
        let mut copy = candidate.clone();
        copy.name = base_name.to_string();
        copy.id = deterministic_node_id(base_name);
        copy.original_domain = if is_ip_address(&copy.server) {
            clean_non_ip_domain(copy.original_domain.as_deref())
        } else {
            None
        };
        return copy;
    }
    let stem = if base_name.is_empty() {
        "节点"
    } else {
        base_name
    };
    let mut idx = 2usize;
    let mut unique = format!("{stem} ({idx})");
    while existing_names.contains(&unique) {
        idx += 1;
        unique = format!("{stem} ({idx})");
    }
    update_node_basic_fields(
        candidate,
        &unique,
        &candidate.server,
        candidate.port,
        candidate.udp,
        candidate.dialer_proxy.clone(),
    )
}

pub fn is_ip_address(host: &str) -> bool {
    let clean = host
        .trim()
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host.trim())
        .trim();
    !clean.is_empty() && clean.parse::<IpAddr>().is_ok()
}

fn clean_non_ip_domain(domain: Option<&str>) -> Option<String> {
    domain
        .map(str::trim)
        .filter(|d| !d.is_empty() && !is_ip_address(d))
        .map(|d| d.to_string())
}

pub fn replace_node_server_with_ip(node: &ProxyNode, resolved_ip: &str) -> ProxyNode {
    let trimmed_ip = resolved_ip.trim();
    let clean_ip = trimmed_ip
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed_ip)
        .trim();
    if clean_ip.is_empty() {
        return node.clone();
    }

    let old_server = node.server.trim();
    let was_domain = !old_server.is_empty() && !is_ip_address(old_server);
    let preserved_domain = if was_domain {
        Some(old_server.to_string())
    } else {
        clean_non_ip_domain(node.original_domain.as_deref())
    };

    let mut map = parse_map(&node.raw_yaml).unwrap_or_default();
    if !node.name.trim().is_empty() && !map.contains_key("name") {
        map.insert("name".into(), Value::String(node.name.trim().to_string()));
    }
    if !node.proxy_type.trim().is_empty() && !map.contains_key("type") {
        map.insert(
            "type".into(),
            Value::String(node.proxy_type.trim().to_string()),
        );
    }
    map.insert("server".into(), Value::String(clean_ip.to_string()));
    if !map.contains_key("port") {
        map.insert("port".into(), Value::Number(node.port.into()));
    }
    if !map.contains_key("udp") {
        map.insert("udp".into(), Value::Bool(node.udp));
    }
    if let Some(ref dp) = node.dialer_proxy {
        let dp_trim = dp.trim();
        if !dp_trim.is_empty() && !map.contains_key("dialer-proxy") {
            map.insert("dialer-proxy".into(), Value::String(dp_trim.to_string()));
        }
    }

    if let Some(domain_for_sni) = preserved_domain.as_deref() {
        let type_lower = node.proxy_type.to_ascii_lowercase();
        let tls_enabled =
            val_to_bool(map.get("tls")) == Some(true) || map.contains_key("reality-opts");

        match type_lower.as_str() {
            "trojan" | "hysteria2" | "hysteria" | "tuic" | "anytls" => {
                let disable_sni =
                    type_lower == "tuic" && val_to_bool(map.get("disable-sni")) == Some(true);
                let has_sni = val_to_string(map.get("sni"))
                    .is_some_and(|s| !s.trim().is_empty());
                if !disable_sni && !has_sni {
                    map.insert("sni".into(), Value::String(domain_for_sni.to_string()));
                }
            }
            "vless" | "vmess" => {
                if tls_enabled {
                    let has_servername = val_to_string(map.get("servername"))
                        .is_some_and(|s| !s.trim().is_empty());
                    let has_sni = val_to_string(map.get("sni"))
                        .is_some_and(|s| !s.trim().is_empty());
                    if !has_servername && !has_sni {
                        map.insert(
                            "servername".into(),
                            Value::String(domain_for_sni.to_string()),
                        );
                    }
                }
            }
            "http" | "socks5" => {
                if tls_enabled {
                    let has_sni = val_to_string(map.get("sni"))
                        .is_some_and(|s| !s.trim().is_empty());
                    if !has_sni {
                        map.insert("sni".into(), Value::String(domain_for_sni.to_string()));
                    }
                }
            }
            "ss" => {
                let plugin_lower = val_to_string(map.get("plugin"))
                    .map(|s| s.trim().to_ascii_lowercase())
                    .unwrap_or_default();
                if matches!(
                    plugin_lower.as_str(),
                    "obfs" | "simple-obfs" | "v2ray-plugin" | "shadow-tls"
                ) {
                    let mut plugin_opts = map
                        .get("plugin-opts")
                        .and_then(|v| v.as_mapping().cloned())
                        .unwrap_or_default();
                    let has_plugin_host = plugin_opts.iter().any(|(k, v)| {
                        val_to_string(Some(k)).is_some_and(|ks| ks.eq_ignore_ascii_case("host"))
                            && val_to_string(Some(v)).is_some_and(|vs| !vs.trim().is_empty())
                    });
                    if !has_plugin_host {
                        plugin_opts.insert(
                            str_key("host"),
                            Value::String(domain_for_sni.to_string()),
                        );
                        map.insert("plugin-opts".into(), Value::Mapping(plugin_opts));
                    }
                }
            }
            _ => {}
        }

        let network_lower = val_to_string(map.get("network"))
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        if network_lower == "ws" || network_lower == "httpupgrade" {
            let mut ws_opts = map
                .get("ws-opts")
                .and_then(|v| v.as_mapping().cloned())
                .unwrap_or_default();
            let mut headers = ws_opts
                .get(&str_key("headers"))
                .and_then(|v| v.as_mapping().cloned())
                .unwrap_or_default();
            let has_host = headers.iter().any(|(k, v)| {
                val_to_string(Some(k)).is_some_and(|ks| ks.eq_ignore_ascii_case("host"))
                    && val_to_string(Some(v)).is_some_and(|vs| !vs.trim().is_empty())
            });
            if !has_host {
                headers.insert(str_key("Host"), Value::String(domain_for_sni.to_string()));
            }
            ws_opts.insert(str_key("headers"), Value::Mapping(headers));
            map.insert("ws-opts".into(), Value::Mapping(ws_opts));
        } else if network_lower == "h2" {
            let mut h2_opts = map
                .get("h2-opts")
                .and_then(|v| v.as_mapping().cloned())
                .unwrap_or_default();
            let has_h2_host = match h2_opts.get(&str_key("host")) {
                Some(Value::Sequence(seq)) => seq
                    .iter()
                    .any(|v| val_to_string(Some(v)).is_some_and(|s| !s.trim().is_empty())),
                Some(other) => val_to_string(Some(other)).is_some_and(|s| !s.trim().is_empty()),
                None => false,
            };
            if !has_h2_host {
                h2_opts.insert(
                    str_key("host"),
                    Value::Sequence(vec![Value::String(domain_for_sni.to_string())]),
                );
                map.insert("h2-opts".into(), Value::Mapping(h2_opts));
            }
        } else if network_lower == "http" {
            let mut http_opts = map
                .get("http-opts")
                .and_then(|v| v.as_mapping().cloned())
                .unwrap_or_default();
            let mut headers = http_opts
                .get(&str_key("headers"))
                .and_then(|v| v.as_mapping().cloned())
                .unwrap_or_default();
            let has_host = headers.iter().any(|(k, v)| {
                val_to_string(Some(k)).is_some_and(|ks| ks.eq_ignore_ascii_case("host"))
                    && match v {
                        Value::Sequence(seq) => seq.iter().any(|item| {
                            val_to_string(Some(item)).is_some_and(|s| !s.trim().is_empty())
                        }),
                        other => val_to_string(Some(other)).is_some_and(|s| !s.trim().is_empty()),
                    }
            });
            if !has_host {
                headers.insert(
                    str_key("Host"),
                    Value::Sequence(vec![Value::String(domain_for_sni.to_string())]),
                );
                http_opts.insert(str_key("headers"), Value::Mapping(headers));
                map.insert("http-opts".into(), Value::Mapping(http_opts));
            }
        } else if network_lower == "xhttp" || network_lower == "splithttp" {
            let opts_key = if network_lower == "splithttp"
                && map.contains_key("splithttp-opts")
                && !map.contains_key("xhttp-opts")
            {
                "splithttp-opts"
            } else {
                "xhttp-opts"
            };
            let mut xhttp_opts = map
                .get(opts_key)
                .and_then(|v| v.as_mapping().cloned())
                .unwrap_or_default();
            let has_host = val_to_string(xhttp_opts.get(&str_key("host")))
                .is_some_and(|s| !s.trim().is_empty());
            if !has_host {
                xhttp_opts.insert(str_key("host"), Value::String(domain_for_sni.to_string()));
                map.insert(opts_key.into(), Value::Mapping(xhttp_opts));
            }
        }

        if type_lower == "wireguard" {
            if let Some(Value::Sequence(peers)) = map.get_mut("peers") {
                for peer in peers.iter_mut() {
                    if let Some(peer_map) = peer.as_mapping_mut() {
                        let peer_srv = val_to_string(peer_map.get(&str_key("server")))
                            .map(|s| s.trim().to_string())
                            .unwrap_or_default();
                        if peer_srv.is_empty()
                            || peer_srv == old_server
                            || peer_srv == domain_for_sni
                        {
                            peer_map.insert(
                                str_key("server"),
                                Value::String(clean_ip.to_string()),
                            );
                        }
                    }
                }
            }
        }
    }

    let mut updated = node.clone();
    updated.id = deterministic_node_id(&updated.name);
    updated.server = clean_ip.to_string();
    updated.original_domain = preserved_domain;
    updated.raw_yaml = dump_map(&map);
    updated
}

pub fn restore_node_domain(node: &ProxyNode) -> Option<ProxyNode> {
    let orig = clean_non_ip_domain(node.original_domain.as_deref())?;

    let mut map = parse_map(&node.raw_yaml).unwrap_or_default();
    if !node.name.trim().is_empty() && !map.contains_key("name") {
        map.insert("name".into(), Value::String(node.name.trim().to_string()));
    }
    if !node.proxy_type.trim().is_empty() && !map.contains_key("type") {
        map.insert(
            "type".into(),
            Value::String(node.proxy_type.trim().to_string()),
        );
    }
    let old_server = node.server.trim().to_string();
    map.insert("server".into(), Value::String(orig.clone()));
    if node.proxy_type.eq_ignore_ascii_case("wireguard") {
        if let Some(Value::Sequence(peers)) = map.get_mut("peers") {
            for peer in peers.iter_mut() {
                if let Some(peer_map) = peer.as_mapping_mut() {
                    let peer_srv = val_to_string(peer_map.get(&str_key("server")))
                        .map(|s| s.trim().to_string())
                        .unwrap_or_default();
                    if peer_srv == old_server {
                        peer_map.insert(str_key("server"), Value::String(orig.clone()));
                    }
                }
            }
        }
    }
    if !map.contains_key("port") {
        map.insert("port".into(), Value::Number(node.port.into()));
    }
    if !map.contains_key("udp") {
        map.insert("udp".into(), Value::Bool(node.udp));
    }
    if let Some(ref dp) = node.dialer_proxy {
        let dp_trim = dp.trim();
        if !dp_trim.is_empty() && !map.contains_key("dialer-proxy") {
            map.insert("dialer-proxy".into(), Value::String(dp_trim.to_string()));
        }
    }

    let mut updated = node.clone();
    updated.id = deterministic_node_id(&updated.name);
    updated.server = orig;
    updated.original_domain = None;
    updated.raw_yaml = dump_map(&map);
    Some(updated)
}

pub fn copy_node_to_profile(
    target: &SplitProfile,
    node: &ProxyNode,
    target_groups: &[String],
) -> (SplitProfile, ProxyNode) {
    let mut valid_target_entries: HashSet<&str> =
        target.proxy_groups.iter().map(|g| g.name.as_str()).collect();
    for p in &target.proxies {
        valid_target_entries.insert(p.name.as_str());
    }
    let preserved_dialer = node
        .dialer_proxy
        .as_deref()
        .filter(|&d| valid_target_entries.contains(d) && d != node.name)
        .map(|d| d.to_string());

    let mut raw_copy = node.clone();
    raw_copy.id = deterministic_node_id(&node.name);
    raw_copy.source = NodeSource::Custom;
    raw_copy.subscription_id = None;

    let base_copy = update_node_basic_fields(
        &raw_copy,
        &node.name,
        &node.server,
        node.port,
        node.udp,
        preserved_dialer,
    );

    let existing_names: HashSet<String> = target.proxies.iter().map(|p| p.name.clone()).collect();
    let unique_node = ensure_unique_node_name(&base_copy, &existing_names);

    let mut new_proxies = Vec::with_capacity(target.proxies.len() + 1);
    new_proxies.push(unique_node.clone());
    new_proxies.extend(target.proxies.iter().cloned());

    let group_set: HashSet<&str> = target_groups.iter().map(String::as_str).collect();
    let updated_groups = if group_set.is_empty() {
        target.proxy_groups.clone()
    } else {
        target
            .proxy_groups
            .iter()
            .map(|group| {
                if group_set.contains(group.name.as_str())
                    && !group.proxies.contains(&unique_node.name)
                {
                    let mut members = group.proxies.clone();
                    members.push(unique_node.name.clone());
                    build_proxy_group(
                        Some(group.id.clone()),
                        &group.name,
                        &group.group_type,
                        members,
                        group.url.clone(),
                        group.interval,
                        Some(&group.raw_yaml),
                        group.enabled,
                    )
                } else {
                    group.clone()
                }
            })
            .collect()
    };

    let mut updated_target = target.clone();
    updated_target.meta.updated_at = now_millis();
    updated_target.meta.node_count = new_proxies.len();
    updated_target.meta.group_count = updated_groups.len();
    updated_target.meta.rule_count = updated_target.rules.len();
    updated_target.meta.relay_bound_count = count_relay_bound(&new_proxies);
    updated_target.meta.subscription_count = updated_target.node_subscriptions.len();
    updated_target.proxies = new_proxies;
    updated_target.proxy_groups = updated_groups;

    (updated_target, unique_node)
}

pub fn build_global_node_pool(all_profiles: &[SplitProfile]) -> Vec<GlobalPoolNode> {
    let mut ordered: Vec<&SplitProfile> = all_profiles.iter().collect();
    ordered.sort_by_key(|p| usize::from(p.meta.is_composed));

    let mut seen_fingerprints: HashSet<String> = HashSet::new();
    let mut seen_origin_and_name: HashSet<String> = HashSet::new();
    let mut result = Vec::new();

    for profile in ordered {
        for node in &profile.proxies {
            let origin_id = node
                .origin_profile_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&profile.meta.id)
                .to_string();
            let origin_name = node
                .origin_profile_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&profile.meta.name)
                .to_string();

            let origin_key = format!("{origin_id}::{}", node.name.trim());
            if profile.meta.is_composed && seen_origin_and_name.contains(&origin_key) {
                continue;
            }

            let fp = format!(
                "{}|{}|{}|{}",
                node.name.trim(),
                node.proxy_type.to_ascii_lowercase(),
                node.server.to_ascii_lowercase(),
                node.port
            );
            if !seen_fingerprints.insert(fp) {
                continue;
            }
            seen_origin_and_name.insert(origin_key);

            let key = format!("{}::{}", profile.meta.id, node.id);
            let mut tagged_node = node.clone();
            tagged_node.origin_profile_id = Some(origin_id.clone());
            tagged_node.origin_profile_name = Some(origin_name.clone());

            result.push(GlobalPoolNode {
                key,
                node: tagged_node,
                origin_profile_id: origin_id,
                origin_profile_name: origin_name,
            });
        }
    }

    result
}

pub fn compose_custom_profile(
    name: &str,
    base: &SplitProfile,
    inc_base_groups: bool,
    inc_base_rules: bool,
    donors: &[DonorSelection],
    selected_pool_nodes: &[GlobalPoolNode],
    auto_populate_groups: &HashSet<String>,
) -> SplitProfile {
    let mut seen_names: HashSet<String> = HashSet::new();
    let mut picked_nodes = Vec::with_capacity(selected_pool_nodes.len());

    for pool_node in selected_pool_nodes {
        let mut raw_copy = pool_node.node.clone();
        raw_copy.id = deterministic_node_id(&raw_copy.name);
        raw_copy.source = NodeSource::Custom;
        raw_copy.subscription_id = None;
        raw_copy.origin_profile_id = Some(pool_node.origin_profile_id.clone());
        raw_copy.origin_profile_name = Some(pool_node.origin_profile_name.clone());

        let unique = ensure_unique_node_name(&raw_copy, &seen_names);
        seen_names.insert(unique.name.clone());
        picked_nodes.push(unique);
    }

    let picked_node_names: Vec<String> = picked_nodes.iter().map(|n| n.name.clone()).collect();

    let mut merged_groups: Vec<ProxyGroupEntry> = Vec::new();
    let mut existing_group_names: HashSet<String> = HashSet::new();
    let mut donor_imported_groups: Vec<(usize, Vec<ProxyGroupEntry>)> = Vec::new();

    if inc_base_groups {
        for g in &base.proxy_groups {
            if existing_group_names.insert(g.name.clone()) {
                let mut copy_g = g.clone();
                copy_g.id = deterministic_group_id(&copy_g.name);
                merged_groups.push(copy_g);
            }
        }
    }
    for (donor_idx, donor) in donors.iter().enumerate() {
        let mut imported_for_this = Vec::new();
        for g in &donor.donor_profile.proxy_groups {
            if donor.selected_group_names.contains(&g.name)
                && existing_group_names.insert(g.name.clone())
            {
                let mut copy_g = g.clone();
                copy_g.id = deterministic_group_id(&copy_g.name);
                imported_for_this.push(copy_g.clone());
                merged_groups.push(copy_g);
            }
        }
        if !imported_for_this.is_empty() {
            donor_imported_groups.push((donor_idx, imported_for_this));
        }
    }

    if merged_groups.is_empty() && !picked_node_names.is_empty() {
        let mut default_members = picked_node_names.clone();
        default_members.push("DIRECT".to_string());
        let default_group = build_proxy_group(
            None,
            "🚀 节点选择",
            "select",
            default_members,
            None,
            None,
            None,
            true,
        );
        existing_group_names.insert(default_group.name.clone());
        merged_groups.push(default_group);
    }

    let mut valid_names_for_groups: HashSet<String> =
        BUILTIN_POLICIES.iter().map(|&s| s.to_string()).collect();
    valid_names_for_groups.extend(existing_group_names.iter().cloned());
    valid_names_for_groups.extend(picked_node_names.iter().cloned());

    let final_groups: Vec<ProxyGroupEntry> = merged_groups
        .into_iter()
        .map(|group| {
            let mut surviving: Vec<String> = group
                .proxies
                .iter()
                .filter(|m| valid_names_for_groups.contains(*m))
                .cloned()
                .collect();
            if auto_populate_groups.contains(&group.name) {
                surviving.extend(picked_node_names.iter().cloned());
            }
            let members = distinct_strings(surviving.iter());
            build_proxy_group(
                Some(group.id),
                &group.name,
                &group.group_type,
                members,
                group.url,
                group.interval,
                Some(&group.raw_yaml),
                group.enabled,
            )
        })
        .collect();

    let mut valid_dialer_targets: HashSet<String> = existing_group_names;
    valid_dialer_targets.extend(picked_node_names);

    let final_nodes: Vec<ProxyNode> = picked_nodes
        .into_iter()
        .map(|node| {
            if node
                .dialer_proxy
                .as_deref()
                .is_some_and(|d| !d.trim().is_empty() && !valid_dialer_targets.contains(d))
            {
                update_node_basic_fields(&node, &node.name, &node.server, node.port, node.udp, None)
            } else {
                node
            }
        })
        .collect();

    let mut final_rules: Vec<RuleEntry> = if inc_base_rules {
        base.rules
            .iter()
            .map(|r| {
                let mut copy_r = r.clone();
                copy_r.id = new_short_id();
                copy_r
            })
            .collect()
    } else {
        Vec::new()
    };

    let mut providers_map: YamlMap = if !base.rule_providers_yaml.trim().is_empty() {
        parse_map(&base.rule_providers_yaml).unwrap_or_default()
    } else {
        IndexMap::new()
    };

    for donor in donors {
        let chosen_rules: Vec<RuleEntry> = donor
            .donor_profile
            .rules
            .iter()
            .filter(|r| donor.selected_rule_ids.contains(&r.id))
            .map(|r| {
                let mut copy_r = r.clone();
                copy_r.id = new_short_id();
                copy_r
            })
            .collect();
        if !chosen_rules.is_empty() {
            final_rules = insert_rules_before_match(&final_rules, &chosen_rules);
            merge_referenced_rule_providers(
                &mut providers_map,
                &chosen_rules,
                &donor.donor_profile.rule_providers_yaml,
            );
        }
    }

    if final_rules.is_empty() && !final_groups.is_empty() {
        final_rules = vec![
            RuleEntry::new("GEOIP", "LAN", "DIRECT", true),
            RuleEntry::new("GEOIP", "CN", "DIRECT", false),
            RuleEntry::new("MATCH", "", &final_groups[0].name, false),
        ];
    }

    let merged_providers_yaml = if providers_map.is_empty() {
        String::new()
    } else {
        dump_map(&providers_map)
    };

    let mut base_config_yaml = base.base_config_yaml.clone();
    if !donor_imported_groups.is_empty() {
        let mut base_map = parse_map(&base.base_config_yaml).unwrap_or_default();
        let mut proxy_providers_map = base_map
            .get("proxy-providers")
            .and_then(value_to_map)
            .unwrap_or_default();
        let before_pp = proxy_providers_map.len();
        for (donor_idx, imported_groups) in &donor_imported_groups {
            merge_referenced_proxy_providers(
                &mut proxy_providers_map,
                imported_groups,
                &donors[*donor_idx].donor_profile.base_config_yaml,
            );
        }
        if proxy_providers_map.len() > before_pp {
            base_map.insert("proxy-providers".into(), map_to_value(&proxy_providers_map));
            base_config_yaml = dump_map(&base_map);
        }
    }

    let now = now_millis();
    let clean_name = name.trim();
    let meta = ProfileMeta {
        id: new_short_id(),
        name: if clean_name.is_empty() {
            format!("{} · 定制", base.meta.name)
        } else {
            clean_name.to_string()
        },
        subscription_url: String::new(),
        alias: String::new(),
        created_at: now,
        updated_at: now,
        node_count: final_nodes.len(),
        group_count: final_groups.len(),
        rule_count: final_rules.len(),
        relay_bound_count: count_relay_bound(&final_nodes),
        subscription_count: 0,
        is_composed: true,
        base_profile_name: base.meta.name.clone(),
        subscription_userinfo: String::new(),
    };

    SplitProfile {
        meta,
        base_config_yaml,
        proxies: final_nodes,
        proxy_groups: final_groups,
        rules: final_rules,
        rule_providers_yaml: merged_providers_yaml,
        node_subscriptions: Vec::new(),
    }
}

pub fn mixin_from_donor(
    target: &SplitProfile,
    donor: &SplitProfile,
    group_names: &HashSet<String>,
    rule_ids: &HashSet<String>,
    populate_current_nodes: bool,
) -> (SplitProfile, usize, usize, usize) {
    let current_node_names: Vec<String> = target.proxies.iter().map(|n| n.name.clone()).collect();
    let mut existing_group_names: HashSet<String> =
        target.proxy_groups.iter().map(|g| g.name.clone()).collect();
    let mut added_groups: Vec<ProxyGroupEntry> = Vec::new();

    for g in &donor.proxy_groups {
        if group_names.contains(&g.name) && existing_group_names.insert(g.name.clone()) {
            let members = if populate_current_nodes && !current_node_names.is_empty() {
                let mut combined: Vec<String> = g
                    .proxies
                    .iter()
                    .filter(|m| {
                        BUILTIN_POLICIES.contains(&m.as_str()) || existing_group_names.contains(*m)
                    })
                    .cloned()
                    .collect();
                combined.extend(current_node_names.iter().cloned());
                distinct_strings(combined.iter())
            } else {
                g.proxies.clone()
            };
            added_groups.push(build_proxy_group(
                None,
                &g.name,
                &g.group_type,
                members,
                g.url.clone(),
                g.interval,
                Some(&g.raw_yaml),
                g.enabled,
            ));
        }
    }

    let added_groups_count = added_groups.len();
    let mut merged_groups = Vec::with_capacity(target.proxy_groups.len() + added_groups_count);
    merged_groups.extend(target.proxy_groups.iter().cloned());
    merged_groups.extend(added_groups);

    let chosen_rules: Vec<RuleEntry> = donor
        .rules
        .iter()
        .filter(|r| rule_ids.contains(&r.id))
        .map(|r| {
            let mut copy_r = r.clone();
            copy_r.id = new_short_id();
            copy_r
        })
        .collect();

    let before_rule_count = target.rules.len();
    let merged_rules = if !chosen_rules.is_empty() {
        insert_rules_before_match(&target.rules, &chosen_rules)
    } else {
        target.rules.clone()
    };
    let added_rules_count = merged_rules.len().saturating_sub(before_rule_count);

    let mut providers_map: YamlMap = if !target.rule_providers_yaml.trim().is_empty() {
        parse_map(&target.rule_providers_yaml).unwrap_or_default()
    } else {
        IndexMap::new()
    };
    let before_provider_count = providers_map.len();
    if !chosen_rules.is_empty() {
        merge_referenced_rule_providers(
            &mut providers_map,
            &chosen_rules,
            &donor.rule_providers_yaml,
        );
    }
    let added_providers_count = providers_map.len().saturating_sub(before_provider_count);
    let merged_providers_yaml = if providers_map.is_empty() {
        String::new()
    } else {
        dump_map(&providers_map)
    };

    let mut updated_base_yaml = target.base_config_yaml.clone();
    let added_group_slice = &merged_groups[target.proxy_groups.len()..];
    let added_proxy_providers_count = if !added_group_slice.is_empty() {
        let mut base_map = parse_map(&target.base_config_yaml).unwrap_or_default();
        let mut proxy_providers_map = base_map
            .get("proxy-providers")
            .and_then(value_to_map)
            .unwrap_or_default();
        let before_pp = proxy_providers_map.len();
        merge_referenced_proxy_providers(
            &mut proxy_providers_map,
            added_group_slice,
            &donor.base_config_yaml,
        );
        let added_pp = proxy_providers_map.len().saturating_sub(before_pp);
        if added_pp > 0 {
            base_map.insert("proxy-providers".into(), map_to_value(&proxy_providers_map));
            updated_base_yaml = dump_map(&base_map);
        }
        added_pp
    } else {
        0
    };

    let mut updated = target.clone();
    updated.meta.updated_at = now_millis();
    updated.meta.group_count = merged_groups.len();
    updated.meta.rule_count = merged_rules.len();
    updated.base_config_yaml = updated_base_yaml;
    updated.proxy_groups = merged_groups;
    updated.rules = merged_rules;
    updated.rule_providers_yaml = merged_providers_yaml;

    (
        updated,
        added_groups_count,
        added_rules_count,
        added_providers_count + added_proxy_providers_count,
    )
}

pub fn sync_nodes_from_pool(target: &SplitProfile, pool: &[GlobalPoolNode]) -> (SplitProfile, usize) {
    let self_prefix = format!("{}::", target.meta.id);
    let mut by_origin_and_name: IndexMap<String, &GlobalPoolNode> = IndexMap::new();
    let mut by_name: IndexMap<String, &GlobalPoolNode> = IndexMap::new();

    for entry in pool {
        if entry.key.starts_with(&self_prefix) {
            continue;
        }
        by_origin_and_name
            .entry(format!("{}::{}", entry.origin_profile_id, entry.node.name))
            .or_insert(entry);
        by_name.entry(entry.node.name.clone()).or_insert(entry);
    }

    let mut synced_count = 0usize;
    let refreshed_nodes: Vec<ProxyNode> = target
        .proxies
        .iter()
        .map(|node| {
            let matched = node
                .origin_profile_id
                .as_deref()
                .and_then(|oid| by_origin_and_name.get(&format!("{oid}::{}", node.name)).copied())
                .or_else(|| by_name.get(&node.name).copied());

            if let Some(entry) = matched {
                if entry.origin_profile_id != target.meta.id {
                    let fresh = &entry.node;
                    let mut template = fresh.clone();
                    template.id = node.id.clone();
                    template.source = node.source;
                    template.subscription_id = node.subscription_id.clone();
                    template.origin_profile_id = Some(entry.origin_profile_id.clone());
                    template.origin_profile_name = Some(entry.origin_profile_name.clone());

                    let merged = update_node_basic_fields(
                        &template,
                        &node.name,
                        &fresh.server,
                        fresh.port,
                        fresh.udp,
                        node.dialer_proxy.clone(),
                    );
                    if merged.raw_yaml != node.raw_yaml
                        || merged.server != node.server
                        || merged.port != node.port
                        || merged.original_domain != node.original_domain
                    {
                        synced_count += 1;
                    }
                    return merged;
                }
            }
            node.clone()
        })
        .collect();

    let mut updated = target.clone();
    updated.meta.updated_at = now_millis();
    updated.meta.node_count = refreshed_nodes.len();
    updated.meta.relay_bound_count = count_relay_bound(&refreshed_nodes);
    updated.proxies = refreshed_nodes;

    (updated, synced_count)
}

pub fn parse_nodes_from_yaml(
    yaml_text: &str,
    source: NodeSource,
    sub_id: Option<&str>,
) -> Result<Vec<ProxyNode>, String> {
    let cleaned = sanitize_raw_node_yaml(yaml_text);
    if cleaned.trim().is_empty() {
        return Err("请输入节点 YAML 内容".to_string());
    }

    // Stage 1: Lossless multi-document YAML parse
    if let Ok(docs) = parse_all(&cleaned) {
        let mut extracted = Vec::new();
        for doc in &docs {
            extract_nodes_from_parsed_value(doc, source, sub_id, &mut extracted);
        }
        if !extracted.is_empty() && extracted.iter().all(is_valid_parsed_node) {
            return Ok(deduplicate_nodes(&extracted));
        }
    }

    // Stage 2 & 3: Chunk split + dedent / structural ragged-indent repair
    let raw_lines: Vec<String> = cleaned.lines().map(|l| l.to_string()).collect();
    let chunks = split_into_node_chunks(&raw_lines);
    let mut repaired = Vec::new();
    for chunk in &chunks {
        if let Some(node) = parse_single_node_chunk(chunk, source, sub_id) {
            if is_valid_parsed_node(&node) {
                repaired.push(node);
            }
        }
    }

    if !repaired.is_empty() {
        return Ok(deduplicate_nodes(&repaired));
    }

    Err("未能识别有效节点 YAML，请确认包含 name / type / server / port 字段".to_string())
}

fn is_valid_parsed_node(node: &ProxyNode) -> bool {
    if node.name.trim().is_empty() || node.server.trim().is_empty() {
        return false;
    }
    if node.proxy_type.trim().is_empty() || node.proxy_type.eq_ignore_ascii_case("unknown") {
        return false;
    }
    if node.name.contains('\n')
        || node.name.contains(" server:")
        || node.name.contains(" type:")
    {
        return false;
    }
    true
}

fn sanitize_raw_node_yaml(raw: &str) -> String {
    let mut text = raw
        .trim_start_matches('\u{FEFF}')
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .trim()
        .to_string();

    if text.starts_with("```") {
        let mut lines: Vec<&str> = text.lines().collect();
        if !lines.is_empty() && lines[0].trim_start().starts_with("```") {
            lines.remove(0);
        }
        if !lines.is_empty() && lines.last().is_some_and(|l| l.trim() == "```") {
            lines.pop();
        }
        text = lines.join("\n");
    }

    let fw_re = yaml_fullwidth_colon_regex();
    let tight_re = yaml_tight_colon_regex();

    text.lines()
        .map(|raw_line| {
            let mut normalized_indent = String::new();
            let mut byte_idx = 0usize;
            for ch in raw_line.chars() {
                match ch {
                    ' ' => normalized_indent.push(' '),
                    '\t' => normalized_indent.push_str("  "),
                    '\u{00A0}' | '\u{3000}' => normalized_indent.push(' '),
                    _ => break,
                }
                byte_idx += ch.len_utf8();
            }
            normalized_indent.push_str(raw_line[byte_idx..].trim_end());
            let mut line = normalized_indent;

            if let Some(caps) = fw_re.captures(&line) {
                line = format!("{}{}: {}", &caps[1], &caps[2], caps[3].trim_start());
            } else {
                let trim_start = line.trim_start();
                if !trim_start.starts_with('{') && !trim_start.starts_with("- {") {
                    if let Some(caps) = tight_re.captures(&line) {
                        let key_lower = caps[2].to_ascii_lowercase();
                        if is_known_colon_key(&key_lower) {
                            line = format!("{}{}: {}", &caps[1], &caps[2], &caps[3]);
                        }
                    }
                }
            }
            line
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn extract_nodes_from_parsed_value(
    parsed: &Value,
    source: NodeSource,
    sub_id: Option<&str>,
    out: &mut Vec<ProxyNode>,
) {
    match parsed {
        Value::Mapping(_) => {
            if let Some(map) = value_to_map(parsed) {
                if let Some(Value::Sequence(proxies_seq)) = map.get("proxies") {
                    for item in proxies_seq {
                        if let Some(item_map) = value_to_map(item) {
                            if let Some(node) = map_to_proxy_node(&item_map, source, sub_id) {
                                out.push(node);
                            }
                        }
                    }
                } else if let Some(node) = map_to_proxy_node(&map, source, sub_id) {
                    out.push(node);
                }
            }
        }
        Value::Sequence(seq) => {
            for item in seq {
                if let Some(item_map) = value_to_map(item) {
                    if let Some(node) = map_to_proxy_node(&item_map, source, sub_id) {
                        out.push(node);
                    }
                }
            }
        }
        _ => {}
    }
}

fn split_into_node_chunks(raw_lines: &[String]) -> Vec<Vec<String>> {
    let mut start_idx = 0usize;
    while start_idx < raw_lines.len() {
        let trimmed = raw_lines[start_idx].trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            start_idx += 1;
        } else {
            break;
        }
    }
    let mut lines: Vec<String> = raw_lines[start_idx..].to_vec();
    if !lines.is_empty() && lines[0].trim().eq_ignore_ascii_case("proxies:") {
        lines.remove(0);
    }

    let mut chunks: Vec<Vec<String>> = Vec::new();
    let mut current: Vec<String> = Vec::new();
    let mut current_has_name = false;
    let mut current_has_core_field = false;

    let flush_current = |chunks: &mut Vec<Vec<String>>,
                         current: &mut Vec<String>,
                         has_name: &mut bool,
                         has_core: &mut bool| {
        if current
            .iter()
            .any(|l| !l.trim().is_empty() && !l.trim_start().starts_with('#'))
        {
            chunks.push(std::mem::take(current));
        } else {
            current.clear();
        }
        *has_name = false;
        *has_core = false;
    };

    let list_re = yaml_list_key_or_flow_regex();
    let kv_re = yaml_key_value_regex();

    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed == "---" || trimmed == "..." {
            flush_current(
                &mut chunks,
                &mut current,
                &mut current_has_name,
                &mut current_has_core_field,
            );
            continue;
        }

        let without_dash = trimmed
            .strip_prefix('-')
            .map(str::trim_start)
            .unwrap_or(trimmed);
        if without_dash.starts_with('{') && without_dash.ends_with('}') {
            flush_current(
                &mut chunks,
                &mut current,
                &mut current_has_name,
                &mut current_has_core_field,
            );
            chunks.push(vec![without_dash.to_string()]);
            continue;
        }

        if let Some(caps) = list_re.captures(&line) {
            let key_after_dash = caps
                .get(1)
                .map(|m| m.as_str().to_ascii_lowercase())
                .unwrap_or_default();
            let starts_new_node = !current.is_empty()
                && (key_after_dash == "name"
                    || key_after_dash.is_empty()
                    || (current_has_name
                        && current_has_core_field
                        && STRICT_TOP_LEVEL_PROXY_KEYS.contains(&key_after_dash.as_str())));
            if starts_new_node {
                flush_current(
                    &mut chunks,
                    &mut current,
                    &mut current_has_name,
                    &mut current_has_core_field,
                );
            }
            if key_after_dash == "name" {
                current_has_name = true;
            }
            if key_after_dash == "server" || key_after_dash == "type" {
                current_has_core_field = true;
            }
            current.push(line);
            continue;
        }

        if let Some(caps) = kv_re.captures(trimmed) {
            let key_lower = caps[1].to_ascii_lowercase();
            if key_lower == "name" && current_has_name && current_has_core_field {
                flush_current(
                    &mut chunks,
                    &mut current,
                    &mut current_has_name,
                    &mut current_has_core_field,
                );
            }
            if key_lower == "name" {
                current_has_name = true;
            }
            if key_lower == "server" || key_lower == "type" {
                current_has_core_field = true;
            }
        }
        current.push(line);
    }

    flush_current(
        &mut chunks,
        &mut current,
        &mut current_has_name,
        &mut current_has_core_field,
    );
    chunks
}

fn parse_single_node_chunk(
    chunk_lines: &[String],
    source: NodeSource,
    sub_id: Option<&str>,
) -> Option<ProxyNode> {
    if chunk_lines.is_empty() {
        return None;
    }

    // 2a: Inline flow map `{name: ..., type: ..., ...}`
    if chunk_lines.len() == 1 {
        let trimmed = chunk_lines[0].trim();
        let one = trimmed
            .strip_prefix('-')
            .map(str::trim_start)
            .unwrap_or(trimmed);
        if one.starts_with('{') && one.ends_with('}') {
            if let Ok(val) = parse_any(one) {
                if let Some(map) = value_to_map(&val) {
                    if let Some(node) = map_to_proxy_node(&map, source, sub_id) {
                        if is_valid_parsed_node(&node) {
                            return Some(node);
                        }
                    }
                }
            }
        }
    }

    // 2b: First-line-shifted dedent
    {
        let first_stripped = strip_leading_dash(&chunk_lines[0]);
        let first_trimmed = first_stripped.trim_start();
        let tail_lines = &chunk_lines[1..];
        let min_tail_indent = tail_lines
            .iter()
            .filter(|l| !l.trim().is_empty())
            .map(|l| leading_spaces(l))
            .min()
            .unwrap_or(0);

        let mut candidate_lines = Vec::with_capacity(chunk_lines.len());
        candidate_lines.push(quote_unsafe_scalar_if_needed(first_trimmed));
        for t in tail_lines {
            let strip = leading_spaces(t).min(min_tail_indent);
            let dedented = &t[strip..];
            candidate_lines.push(quote_unsafe_scalar_if_needed(dedented));
        }
        let joined = candidate_lines.join("\n");
        if let Ok(val) = parse_any(&joined) {
            if let Some(map) = value_to_map(&val) {
                if let Some(node) = map_to_proxy_node(&map, source, sub_id) {
                    if is_valid_parsed_node(&node) {
                        return Some(node);
                    }
                }
            }
        }
    }

    // 2c: Full structural re-indenter for arbitrarily ragged / misaligned lines
    let rebuilt = rebuild_ragged_node_yaml(chunk_lines);
    if let Ok(val) = parse_any(&rebuilt) {
        if let Some(map) = value_to_map(&val) {
            if let Some(node) = map_to_proxy_node(&map, source, sub_id) {
                if is_valid_parsed_node(&node) {
                    return Some(node);
                }
            }
        }
    }

    None
}

struct YamlContainerFrame {
    key: String,
    source_indent: usize,
    out_level: usize,
}

fn rebuild_ragged_node_yaml(chunk_lines: &[String]) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut stack: VecDeque<YamlContainerFrame> = VecDeque::new();
    let kv_re = yaml_key_value_regex();

    for (idx, raw_line) in chunk_lines.iter().enumerate() {
        let effective_line = if idx == 0 {
            strip_leading_dash(raw_line)
        } else {
            raw_line.clone()
        };
        let raw_indent = leading_spaces(&effective_line);
        let trimmed = effective_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        if trimmed.starts_with("- ") || trimmed == "-" {
            let level = stack.back().map(|f| f.out_level).unwrap_or(0);
            if level > 0 {
                out.push(format!("{}{trimmed}", "  ".repeat(level)));
            } else {
                let stripped = trimmed
                    .strip_prefix('-')
                    .map(str::trim_start)
                    .unwrap_or("");
                if !stripped.is_empty() {
                    out.push(quote_unsafe_scalar_if_needed(stripped));
                }
            }
            continue;
        }

        if let Some(caps) = kv_re.captures(trimmed) {
            let key = &caps[1];
            let key_lower = key.to_ascii_lowercase();
            let raw_val = &caps[2];

            let is_definite_top_level = STRICT_TOP_LEVEL_PROXY_KEYS.contains(&key_lower.as_str())
                || ((key_lower == "server" || key_lower == "port")
                    && !stack.iter().any(|f| f.key == "peers"))
                || ((key_lower == "tls"
                    || key_lower == "skip-cert-verify"
                    || key_lower == "fingerprint")
                    && !stack.iter().any(|f| f.key == "plugin-opts"));

            if is_definite_top_level {
                stack.clear();
            } else {
                while stack
                    .back()
                    .is_some_and(|f| raw_indent <= f.source_indent)
                {
                    stack.pop_back();
                }
            }

            let out_level = stack.back().map(|f| f.out_level).unwrap_or(0);
            out.push(format!(
                "{}{}",
                "  ".repeat(out_level),
                format_key_value_line(key, raw_val)
            ));

            if raw_val.trim().is_empty() {
                stack.push_back(YamlContainerFrame {
                    key: key_lower,
                    source_indent: raw_indent,
                    out_level: out_level + 1,
                });
            }
        } else {
            let out_level = stack.back().map(|f| f.out_level).unwrap_or(0);
            out.push(format!("{}{trimmed}", "  ".repeat(out_level)));
        }
    }

    out.join("\n")
}

fn strip_leading_dash(line: &str) -> String {
    let indent = leading_spaces(line);
    let trimmed = &line[indent..];
    if let Some(after_dash) = trimmed.strip_prefix("- ") {
        format!("{}{after_dash}", " ".repeat(indent + 2))
    } else {
        line.to_string()
    }
}

fn leading_spaces(line: &str) -> usize {
    line.bytes().take_while(|&b| b == b' ').count()
}

fn quote_unsafe_scalar_if_needed(line: &str) -> String {
    let indent = leading_spaces(line);
    let trimmed = &line[indent..];
    if trimmed.starts_with("- ") || trimmed.starts_with('#') {
        return line.to_string();
    }
    let Some(caps) = yaml_key_value_regex().captures(trimmed) else {
        return line.to_string();
    };
    format!(
        "{}{}",
        " ".repeat(indent),
        format_key_value_line(&caps[1], &caps[2])
    )
}

fn format_key_value_line(key: &str, raw_val: &str) -> String {
    let trimmed_val = raw_val.trim();
    if trimmed_val.is_empty() {
        return format!("{key}:");
    }
    let is_double_quoted =
        trimmed_val.len() >= 2 && trimmed_val.starts_with('"') && trimmed_val.ends_with('"');
    let is_single_quoted =
        trimmed_val.len() >= 2 && trimmed_val.starts_with('\'') && trimmed_val.ends_with('\'');
    if is_double_quoted || is_single_quoted {
        return format!("{key}: {trimmed_val}");
    }

    let key_lower = key.to_ascii_lowercase();
    let is_flow_map = trimmed_val.starts_with('{') && trimmed_val.ends_with('}');
    let is_flow_list = trimmed_val.starts_with('[') && trimmed_val.ends_with(']');
    let first_ch = trimmed_val.chars().next().unwrap_or(' ');

    let needs_quote = if key_lower == "name" {
        matches!(
            first_ch,
            '[' | '{' | '@' | '`' | '*' | '&' | '!' | '%' | '|' | '>' | '?' | '-' | ':' | '#' | ','
        ) || trimmed_val.contains(": ")
            || trimmed_val.contains(" #")
    } else if is_flow_map || is_flow_list {
        false
    } else {
        matches!(first_ch, '@' | '`' | '*' | '&' | '%' | '[' | '{')
            || trimmed_val.contains(": ")
    };

    if needs_quote {
        let escaped = trimmed_val.replace('\\', "\\\\").replace('"', "\\\"");
        format!("{key}: \"{escaped}\"")
    } else {
        format!("{key}: {trimmed_val}")
    }
}

pub fn map_to_proxy_node(
    map: &YamlMap,
    source: NodeSource,
    sub_id: Option<&str>,
) -> Option<ProxyNode> {
    let name = val_to_string(map.get("name"))?
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }

    let proxy_type = val_to_string(map.get("type"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string());
    let server = val_to_string(map.get("server"))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let port = val_to_u16(map.get("port"))
        .filter(|&p| p > 0)
        .unwrap_or(443);
    let udp = val_to_bool(map.get("udp")).unwrap_or(true);
    let dialer_proxy = val_to_string(map.get("dialer-proxy"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != &name);

    Some(ProxyNode {
        id: deterministic_node_id(&name),
        name,
        proxy_type,
        server,
        port,
        udp,
        dialer_proxy,
        source,
        subscription_id: sub_id.map(|s| s.to_string()),
        origin_profile_id: None,
        origin_profile_name: None,
        original_domain: None,
        raw_yaml: dump_map(map),
    })
}

pub fn map_to_proxy_group(map: &YamlMap) -> Option<ProxyGroupEntry> {
    let name = val_to_string(map.get("name"))?
        .trim()
        .to_string();
    if name.is_empty() {
        return None;
    }

    let group_type = val_to_string(map.get("type"))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "select".to_string());

    let proxies = match map.get("proxies") {
        Some(Value::Sequence(seq)) => seq
            .iter()
            .filter_map(|v| val_to_string(Some(v)))
            .collect(),
        _ => Vec::new(),
    };
    let url = val_to_string(map.get("url")).filter(|s| !s.trim().is_empty());
    let interval = val_to_u32(map.get("interval"));

    Some(ProxyGroupEntry {
        id: deterministic_group_id(&name),
        name,
        group_type,
        proxies,
        url,
        interval,
        raw_yaml: dump_map(map),
        enabled: true,
    })
}

pub fn parse_rule_line(line: &str) -> RuleEntry {
    let parts: Vec<&str> = line
        .split(',')
        .map(str::trim)
        .enumerate()
        .filter_map(|(idx, s)| if idx < 3 || !s.is_empty() { Some(s) } else { None })
        .collect();

    if parts.len() >= 4 {
        let no_resolve = parts[3..]
            .iter()
            .any(|p| p.eq_ignore_ascii_case("no-resolve"));
        RuleEntry::new(parts[0], parts[1], parts[2], no_resolve)
    } else if parts.len() == 3 {
        RuleEntry::new(parts[0], parts[1], parts[2], false)
    } else if parts.len() == 2 {
        RuleEntry::new(parts[0], "", parts[1], false)
    } else {
        let target = parts
            .first()
            .copied()
            .filter(|s| !s.is_empty())
            .unwrap_or("DIRECT");
        RuleEntry::new("MATCH", "", target, false)
    }
}

pub fn deduplicate_nodes(nodes: &[ProxyNode]) -> Vec<ProxyNode> {
    let mut seen: HashSet<String> = HashSet::with_capacity(nodes.len());
    nodes
        .iter()
        .map(|node| {
            let unique = ensure_unique_node_name(node, &seen);
            seen.insert(unique.name.clone());
            unique
        })
        .collect()
}

pub fn normalize_proxy_groups(groups: &[ProxyGroupEntry]) -> Vec<ProxyGroupEntry> {
    let mut seen: HashSet<String> = HashSet::with_capacity(groups.len());
    let mut out = Vec::with_capacity(groups.len());
    for g in groups {
        let clean_name = g.name.trim().to_string();
        if clean_name.is_empty() || !seen.insert(clean_name.clone()) {
            continue;
        }
        let mut copy = g.clone();
        copy.name = clean_name.clone();
        copy.id = deterministic_group_id(&clean_name);
        out.push(copy);
    }
    out
}

fn has_dynamic_group_members(map: &YamlMap) -> bool {
    let has_use = match map.get("use") {
        Some(Value::Sequence(seq)) => !seq.is_empty(),
        Some(Value::String(s)) => !s.trim().is_empty(),
        _ => false,
    };
    let include_all = val_to_bool(map.get("include-all")) == Some(true);
    let include_all_proxies = val_to_bool(map.get("include-all-proxies")) == Some(true);
    let include_all_providers = val_to_bool(map.get("include-all-providers")) == Some(true);
    has_use || include_all || include_all_proxies || include_all_providers
}

fn distinct_strings<'a, I>(iter: I) -> Vec<String>
where
    I: Iterator<Item = &'a String>,
{
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in iter {
        if seen.insert(item.clone()) {
            out.push(item.clone());
        }
    }
    out
}

fn insert_rules_before_match(existing: &[RuleEntry], incoming: &[RuleEntry]) -> Vec<RuleEntry> {
    let mut seen_keys: HashSet<String> = existing
        .iter()
        .map(|r| r.to_clash_rule_string().to_lowercase())
        .collect();
    let unique_incoming: Vec<RuleEntry> = incoming
        .iter()
        .filter(|r| seen_keys.insert(r.to_clash_rule_string().to_lowercase()))
        .cloned()
        .collect();
    if unique_incoming.is_empty() {
        return existing.to_vec();
    }

    if let Some(match_idx) = existing
        .iter()
        .position(|r| r.rule_type.eq_ignore_ascii_case("MATCH"))
    {
        let mut out = Vec::with_capacity(existing.len() + unique_incoming.len());
        out.extend_from_slice(&existing[..match_idx]);
        out.extend(unique_incoming);
        out.extend_from_slice(&existing[match_idx..]);
        out
    } else {
        let mut out = Vec::with_capacity(existing.len() + unique_incoming.len());
        out.extend_from_slice(existing);
        out.extend(unique_incoming);
        out
    }
}

fn merge_referenced_rule_providers(
    target_providers: &mut YamlMap,
    rules: &[RuleEntry],
    donor_providers_yaml: &str,
) {
    if donor_providers_yaml.trim().is_empty() {
        return;
    }
    let needed: HashSet<&str> = rules
        .iter()
        .filter(|r| r.rule_type.eq_ignore_ascii_case("RULE-SET") && !r.payload.trim().is_empty())
        .map(|r| r.payload.trim())
        .collect();
    if needed.is_empty() {
        return;
    }
    let Ok(donor_map) = parse_map(donor_providers_yaml) else {
        return;
    };
    for provider_name in needed {
        if !target_providers.contains_key(provider_name) {
            if let Some(val) = donor_map.get(provider_name) {
                target_providers.insert(provider_name.to_string(), val.clone());
            }
        }
    }
}

fn merge_referenced_proxy_providers(
    target_providers: &mut YamlMap,
    groups: &[ProxyGroupEntry],
    donor_base_yaml: &str,
) {
    if donor_base_yaml.trim().is_empty() || groups.is_empty() {
        return;
    }

    let mut need_all = false;
    let mut needed: HashSet<String> = HashSet::new();
    for g in groups {
        let Ok(gmap) = parse_map(&g.raw_yaml) else {
            continue;
        };
        if val_to_bool(gmap.get("include-all-providers")) == Some(true)
            || val_to_bool(gmap.get("include-all")) == Some(true)
        {
            need_all = true;
        }
        match gmap.get("use") {
            Some(Value::Sequence(seq)) => {
                for item in seq {
                    if let Some(name) = val_to_string(Some(item)) {
                        let clean = name.trim();
                        if !clean.is_empty() {
                            needed.insert(clean.to_string());
                        }
                    }
                }
            }
            Some(Value::String(s)) => {
                let clean = s.trim();
                if !clean.is_empty() {
                    needed.insert(clean.to_string());
                }
            }
            _ => {}
        }
    }

    if !need_all && needed.is_empty() {
        return;
    }

    let Ok(donor_base) = parse_map(donor_base_yaml) else {
        return;
    };
    let Some(donor_providers) = donor_base.get("proxy-providers").and_then(value_to_map) else {
        return;
    };

    if need_all {
        for (name, val) in donor_providers {
            if !target_providers.contains_key(&name) {
                target_providers.insert(name, val);
            }
        }
    } else {
        for name in needed {
            if !target_providers.contains_key(&name) {
                if let Some(val) = donor_providers.get(&name) {
                    target_providers.insert(name, val.clone());
                }
            }
        }
    }
}

fn count_relay_bound(nodes: &[ProxyNode]) -> usize {
    nodes
        .iter()
        .filter(|n| n.dialer_proxy.as_deref().is_some_and(|d| !d.trim().is_empty()))
        .count()
}

fn default_base_yaml() -> String {
    "mixed-port: 7890\nallow-lan: false\nmode: rule\nlog-level: info\nipv6: true\ndns:\n  enable: true\n  enhanced-mode: fake-ip\n  nameserver:\n    - 223.5.5.5\n    - 119.29.29.29\n"
        .to_string()
}

#[cfg(test)]
mod tests {
    use base64::Engine as _;

    use super::*;
    use crate::models::DesktopSettings;

    const SAMPLE_CLASH_YAML: &str = r#"mixed-port: 7890
allow-lan: false
mode: rule
log-level: info
ipv6: true
dns:
  enable: true
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  nameserver:
    - https://doh.pub/dns-query
    - https://dns.alidns.com/dns-query

proxies:
  - name: "香港 IPLC 01"
    type: vless
    server: hk01.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    tls: true
    udp: true
    flow: xtls-rprx-vision
    servername: www.cloudflare.com
    client-fingerprint: chrome
  - name: "新加坡高速 02"
    type: trojan
    server: sg02.example.com
    port: 443
    password: demo-trojan-password
    sni: sg02.example.com
    udp: true
  - name: "日本东京 03"
    type: hysteria2
    server: jp03.example.com
    port: 8443
    password: demo-hy2-password
    sni: jp03.example.com
    udp: true
  - name: "美国住宅家宽落地"
    type: socks5
    server: 198.51.100.25
    port: 10808
    username: homeuser
    password: homepassword
    udp: true
    dialer-proxy: "♻️ 自动测速"

proxy-groups:
  - name: "🚀 节点选择"
    type: select
    proxies:
      - "♻️ 自动测速"
      - "🏠 家宽落地"
      - "香港 IPLC 01"
      - "新加坡高速 02"
      - "日本东京 03"
      - DIRECT
  - name: "♻️ 自动测速"
    type: url-test
    url: https://www.gstatic.com/generate_204
    interval: 300
    proxies:
      - "香港 IPLC 01"
      - "新加坡高速 02"
      - "日本东京 03"
  - name: "🏠 家宽落地"
    type: select
    proxies:
      - "美国住宅家宽落地"

rules:
  - DOMAIN-SUFFIX,openai.com,🏠 家宽落地
  - DOMAIN-SUFFIX,claude.ai,🏠 家宽落地
  - DOMAIN-SUFFIX,github.com,🚀 节点选择
  - DOMAIN-SUFFIX,google.com,🚀 节点选择
  - GEOIP,LAN,DIRECT,no-resolve
  - GEOIP,CN,DIRECT
  - MATCH,🚀 节点选择
"#;

    #[test]
    fn split_and_compile_roundtrip_preserves_extra_mihomo_fields() {
        let split = split_config(SAMPLE_CLASH_YAML, "测试配置", "").expect("split succeeds");
        assert_eq!(4, split.proxies.len());
        assert_eq!(3, split.proxy_groups.len());
        assert_eq!(7, split.rules.len());
        assert_eq!(1, split.meta.relay_bound_count);
        assert!(split.base_config_yaml.contains("mixed-port: 7890"));

        let hk_node = split
            .proxies
            .iter()
            .find(|n| n.name == "香港 IPLC 01")
            .expect("hk node exists");
        assert!(hk_node.raw_yaml.contains("xtls-rprx-vision"));

        let rich_group_yaml = r#"name: "⚡ 自动测速"
type: url-test
url: https://www.gstatic.com/generate_204
interval: 300
tolerance: 50
lazy: true
icon: https://example.com/icon.png
use:
  - airport-provider
proxies:
  - REJECT-DROP
  - PASS
"#;
        let rich_group = build_proxy_group(
            None,
            "⚡ 自动测速",
            "url-test",
            vec!["REJECT-DROP".to_string(), "PASS".to_string()],
            Some("https://www.gstatic.com/generate_204".to_string()),
            Some(300),
            Some(rich_group_yaml),
            true,
        );
        let group_map = parse_map(&rich_group.raw_yaml).expect("valid group yaml");
        assert_eq!(Some(50), val_to_u32(group_map.get("tolerance")));
        assert_eq!(Some(true), val_to_bool(group_map.get("lazy")));
        assert_eq!(
            Some("https://example.com/icon.png".to_string()),
            val_to_string(group_map.get("icon"))
        );

        // Self-reference guard on dialer-proxy
        let exit_node = split
            .proxies
            .iter()
            .find(|n| n.name == "美国住宅家宽落地")
            .expect("exit node");
        let exit_ids: HashSet<String> = [exit_node.id.clone()].into_iter().collect();
        let self_bound = apply_dialer_proxy(&split.proxies, &exit_ids, Some(&exit_node.name));
        assert!(self_bound
            .iter()
            .find(|n| n.id == exit_node.id)
            .unwrap()
            .dialer_proxy
            .is_none());

        let rebound = apply_dialer_proxy(&split.proxies, &exit_ids, Some("香港 IPLC 01"));
        let mut modified = split.clone();
        modified.proxies = rebound;
        modified.proxy_groups.insert(0, rich_group);

        let compiled = compile_config(&modified);
        let root = parse_map(&compiled).expect("compiled yaml is valid");
        let proxies_seq = root.get("proxies").unwrap().as_sequence().unwrap();
        assert_eq!(4, proxies_seq.len());
    }

    #[test]
    fn disabled_groups_omitted_and_match_rule_falls_back_safely() {
        let split = split_config(SAMPLE_CLASH_YAML, "策略组开关测试", "").expect("split");
        let target_group = "🏠 家宽落地";

        let mut disabled_profile = split.clone();
        for g in &mut disabled_profile.proxy_groups {
            if g.name == target_group {
                g.enabled = false;
            }
        }
        // Also test MATCH fallback when MATCH points to a disabled group
        if let Some(m) = disabled_profile
            .rules
            .iter_mut()
            .find(|r| r.rule_type == "MATCH")
        {
            m.target = target_group.to_string();
        }

        let compiled = parse_map(&compile_config(&disabled_profile)).expect("parse compiled");
        let groups = compiled
            .get("proxy-groups")
            .unwrap()
            .as_sequence()
            .unwrap();
        let group_names: Vec<String> = groups
            .iter()
            .filter_map(|g| val_to_string(value_to_map(g)?.get("name")))
            .collect();
        assert!(!group_names.contains(&target_group.to_string()));

        let rules: Vec<String> = compiled
            .get("rules")
            .unwrap()
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| val_to_string(Some(v)))
            .collect();
        assert!(!rules.iter().any(|r| r.ends_with(",🏠 家宽落地")));
        assert!(rules.iter().any(|r| r == "MATCH,🚀 节点选择"));

        // Re-enable restores losslessly
        for g in &mut disabled_profile.proxy_groups {
            if g.name == target_group {
                g.enabled = true;
            }
        }
        let restored = parse_map(&compile_config(&disabled_profile)).expect("parse restored");
        let restored_rules: Vec<String> = restored
            .get("rules")
            .unwrap()
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| val_to_string(Some(v)))
            .collect();
        assert!(restored_rules
            .iter()
            .any(|r| r == "DOMAIN-SUFFIX,openai.com,🏠 家宽落地"));
    }

    #[test]
    fn uri_parser_supports_all_protocols_ipv6_base64_and_lenient_batch() {
        let vless = uri_parser::parse_uri(
            "vless://11111111-2222-3333-4444-555555555555@hk.example.com:443?security=reality&sni=www.cloudflare.com&fp=chrome&pbk=PUBKEY123&sid=abcd&flow=xtls-rprx-vision&type=tcp#%E9%A6%99%E6%B8%AF%20Reality%2001",
        )
        .expect("vless");
        assert_eq!("香港 Reality 01", vless.name);
        let vless_map = parse_map(&vless.raw_yaml).unwrap();
        assert_eq!(Some(true), val_to_bool(vless_map.get("tls")));
        assert_eq!(
            Some("www.cloudflare.com".to_string()),
            val_to_string(vless_map.get("servername"))
        );

        let vmess_json = r#"{"v":"2","ps":"日本 VMess 01","add":"jp.example.com","port":"443","id":"12345678-1234-1234-1234-1234567890ab","aid":"0","scy":"auto","net":"ws","type":"none","host":"cdn.jp.example.com","path":"/vmess","tls":"tls","sni":"sni.jp.example.com"}"#;
        let vmess_b64 = base64::engine::general_purpose::STANDARD.encode(vmess_json.as_bytes());
        let vmess = uri_parser::parse_uri(&format!("vmess://{vmess_b64}")).expect("vmess");
        assert_eq!("日本 VMess 01", vmess.name);
        assert_eq!(443, vmess.port);

        let hy2 = uri_parser::parse_uri(
            "hy2://secretPass@hy2.example.com:8443?sni=hy2.example.com&obfs=salamander&obfs-password=myobfs&insecure=1#HY2%20Node",
        )
        .expect("hy2");
        assert_eq!("hysteria2", hy2.proxy_type);
        assert_eq!("HY2 Node", hy2.name);

        let tuic = uri_parser::parse_uri(
            "tuic://11111111-2222-3333-4444-555555555555:tuicpass@tuic.example.com:8443?congestion_control=bbr&udp_relay_mode=native&alpn=h3&sni=tuic.example.com#TUIC%20Node",
        )
        .expect("tuic");
        assert_eq!("tuic", tuic.proxy_type);
        assert_eq!("TUIC Node", tuic.name);
        let tuic_map = parse_map(&tuic.raw_yaml).unwrap();
        assert_eq!(
            Some("bbr".to_string()),
            val_to_string(tuic_map.get("congestion-controller"))
        );

        let ss_cred =
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b"aes-256-gcm:myPass");
        let ss = uri_parser::parse_uri(&format!("ss://{ss_cred}@[2001:db8::1]:8388#IPv6%20SS"))
            .expect("ss ipv6");
        assert_eq!("2001:db8::1", ss.server);
        assert_eq!(8388, ss.port);
        assert_eq!("IPv6 SS", ss.name);

        let batch = "# comment\ntrojan://pwd@a.example.com:443#A\nunknownproto://foo@bar:123#Skip\nsocks5://u:p@198.51.100.5:1080#C";
        let (nodes, skipped) = uri_parser::parse_batch_lenient(batch);
        assert_eq!(2, nodes.len());
        assert_eq!(1, skipped);
        assert!(uri_parser::looks_like_uri_list(batch));

        let b64_sub = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(batch.as_bytes());
        let split_b64 = split_config(&b64_sub, "Base64 订阅", "https://example.com/sub")
            .expect("split b64");
        assert_eq!(2, split_b64.proxies.len());
    }

    #[test]
    fn misaligned_tabbed_fullwidth_and_flow_yaml_nodes_repair_cleanly() {
        let shifted = "name: 美国落地 01\n    type: socks5\n    server: 198.51.100.10\n    port: 10808\n    udp: true";
        let n1 = parse_nodes_from_yaml(shifted, NodeSource::Custom, None).expect("shifted");
        assert_eq!("美国落地 01", n1[0].name);
        assert_eq!(10808, n1[0].port);

        let ragged = "```yaml\n  - name：[HK] 香港 01: VIP\n\t\ttype: vless\n   server:hk.example.com\n     port:443\n    uuid: 11111111-2222-3333-4444-555555555555\n  tls: true\n    network: ws\n      ws-opts:\n        path: /ws\n        headers:\n          Host: hk.example.com\n  udp: true\n```";
        let n2 = parse_nodes_from_yaml(ragged, NodeSource::Custom, None).expect("ragged");
        assert_eq!("[HK] 香港 01: VIP", n2[0].name);
        assert_eq!("hk.example.com", n2[0].server);
        let n2_map = parse_map(&n2[0].raw_yaml).unwrap();
        let ws_opts = value_to_map(n2_map.get("ws-opts").unwrap()).unwrap();
        assert_eq!(Some("/ws".to_string()), val_to_string(ws_opts.get("path")));

        let multi = "- name: 节点A\n    type: trojan\n    server: a.example.com\n    port: 443\n    password: p1\n- {name: 节点B, type: ss, server: b.example.com, port: 8388, cipher: aes-128-gcm, password: p2}";
        let multi_nodes = parse_nodes_from_yaml(multi, NodeSource::Custom, None).expect("multi");
        assert_eq!(2, multi_nodes.len());
        assert_eq!("节点B", multi_nodes[1].name);
        assert_eq!(8388, multi_nodes[1].port);
    }

    #[test]
    fn compose_global_pool_sync_and_ruleset_auto_merge_work() {
        let base = split_config(SAMPLE_CLASH_YAML, "基底A", "").expect("base");
        let donor_yaml = r#"proxies:
  - name: "日本东京 B1"
    type: trojan
    server: old-jp.example.com
    port: 443
    password: jp-secret
    udp: true
proxy-groups:
  - name: "🤖 AI 专用"
    type: select
    proxies:
      - "日本东京 B1"
      - DIRECT
rule-providers:
  openai-set:
    type: http
    behavior: domain
    url: https://example.com/openai.yaml
    path: ./ruleset/openai.yaml
    interval: 86400
rules:
  - RULE-SET,openai-set,🤖 AI 专用
  - DOMAIN-SUFFIX,claude.ai,🤖 AI 专用
  - MATCH,DIRECT
"#;
        let donor = split_config(donor_yaml, "规则B", "").expect("donor");
        let pool_v1 = build_global_node_pool(&[base.clone(), donor.clone()]);
        assert_eq!(5, pool_v1.len());

        let picked: Vec<GlobalPoolNode> = pool_v1
            .iter()
            .filter(|p| p.node.name == "香港 IPLC 01" || p.node.name == "日本东京 B1")
            .cloned()
            .collect();
        let donor_rule_ids: HashSet<String> = donor
            .rules
            .iter()
            .filter(|r| r.rule_type != "MATCH")
            .map(|r| r.id.clone())
            .collect();

        let composed = compose_custom_profile(
            "定制主力",
            &base,
            true,
            true,
            &[DonorSelection {
                donor_profile: donor.clone(),
                selected_group_names: ["🤖 AI 专用".to_string()].into_iter().collect(),
                selected_rule_ids: donor_rule_ids,
            }],
            &picked,
            &["🚀 节点选择".to_string(), "🤖 AI 专用".to_string()]
                .into_iter()
                .collect(),
        );

        assert!(composed.meta.is_composed);
        let match_idx = composed
            .rules
            .iter()
            .position(|r| r.rule_type == "MATCH")
            .unwrap();
        let ruleset_idx = composed
            .rules
            .iter()
            .position(|r| r.rule_type == "RULE-SET" && r.payload == "openai-set")
            .unwrap();
        assert!(ruleset_idx < match_idx);

        let compiled_composed = parse_map(&compile_config(&composed)).unwrap();
        let providers = value_to_map(compiled_composed.get("rule-providers").unwrap()).unwrap();
        assert!(providers.contains_key("openai-set"));

        // Bind dialer-proxy on composed node, update donor server/port, and verify pool sync preserves dialer-proxy
        let jp_id = composed
            .proxies
            .iter()
            .find(|n| n.name == "日本东京 B1")
            .unwrap()
            .id
            .clone();
        let mut bound_composed = composed.clone();
        bound_composed.proxies = apply_dialer_proxy(
            &composed.proxies,
            &[jp_id].into_iter().collect(),
            Some("香港 IPLC 01"),
        );

        let mut updated_donor = donor.clone();
        updated_donor.proxies = vec![update_node_basic_fields(
            &donor.proxies[0],
            "日本东京 B1",
            "new-jp.example.com",
            8443,
            true,
            None,
        )];

        let pool_v2 = build_global_node_pool(&[bound_composed.clone(), base, updated_donor]);
        assert_eq!(5, pool_v2.len());
        let (synced, count) = sync_nodes_from_pool(&bound_composed, &pool_v2);
        assert_eq!(1, count);
        let synced_jp = synced
            .proxies
            .iter()
            .find(|n| n.name == "日本东京 B1")
            .unwrap();
        assert_eq!("new-jp.example.com", synced_jp.server);
        assert_eq!(8443, synced_jp.port);
        assert_eq!(Some("香港 IPLC 01".to_string()), synced_jp.dialer_proxy);
    }

    #[test]
    fn sni_and_ws_host_preserved_on_ip_replacement_and_android_json_compatible() {
        let vless_ws = uri_parser::parse_uri(
            "vless://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee@cdn.example.com:443?security=tls&type=ws&path=%2Fws#VLESS%20WS",
        )
        .unwrap();
        let converted = replace_node_server_with_ip(&vless_ws, "203.0.113.42");
        assert_eq!("203.0.113.42", converted.server);
        let map = parse_map(&converted.raw_yaml).unwrap();
        assert_eq!(
            Some("cdn.example.com".to_string()),
            val_to_string(map.get("servername"))
        );
        let ws_opts = value_to_map(map.get("ws-opts").unwrap()).unwrap();
        let headers = value_to_map(ws_opts.get("headers").unwrap()).unwrap();
        assert_eq!(
            Some("cdn.example.com".to_string()),
            val_to_string(headers.get("Host"))
        );

        let trojan_custom = uri_parser::parse_uri(
            "trojan://secret@edge.example.com:443?sni=real-sni.example.com#Trojan",
        )
        .unwrap();
        let converted_trojan = replace_node_server_with_ip(&trojan_custom, "198.51.100.88");
        let t_map = parse_map(&converted_trojan.raw_yaml).unwrap();
        assert_eq!(
            Some("real-sni.example.com".to_string()),
            val_to_string(t_map.get("sni"))
        );

        // Verify Android meta.json (without desktop alias/subscriptionUserinfo) deserializes cleanly
        let android_meta_json = r#"{"id":"abcd1234","name":"Android配置","subscriptionUrl":"https://a.com/sub","createdAt":1700000000000,"updatedAt":1700000000000,"nodeCount":3,"groupCount":2,"ruleCount":5,"relayBoundCount":1,"subscriptionCount":0,"isComposed":false,"baseProfileName":""}"#;
        let meta: ProfileMeta = serde_json::from_str(android_meta_json).expect("android meta");
        assert_eq!("abcd1234", meta.id);
        assert_eq!("", meta.alias);
        assert_eq!("", meta.subscription_userinfo);

        let settings = DesktopSettings::default();
        assert_eq!(17890, settings.sub_port);
        assert!(settings.sub_running);
    }

    #[test]
    fn replace_node_server_with_ip_handles_ipv6_ss_obfs_h2_anytls_and_deterministic_ids() {
        // 1. Hysteria2 without explicit sni -> preserves domain in sni and strips IPv6 brackets
        let hy2_nodes = parse_nodes_from_yaml(
            "- {name: HY2-IPv6, type: hysteria2, server: hy2.example.com, port: 8443, password: secret}",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        let orig_id = hy2_nodes[0].id.clone();
        assert_eq!(orig_id, deterministic_node_id("HY2-IPv6"));
        let hy2_ip = replace_node_server_with_ip(&hy2_nodes[0], "[2001:db8::88]");
        assert_eq!(orig_id, hy2_ip.id);
        assert_eq!("2001:db8::88", hy2_ip.server);
        let hy2_map = parse_map(&hy2_ip.raw_yaml).unwrap();
        assert_eq!(
            Some("2001:db8::88".to_string()),
            val_to_string(hy2_map.get("server"))
        );
        assert_eq!(
            Some("hy2.example.com".to_string()),
            val_to_string(hy2_map.get("sni"))
        );

        // 2. AnyTLS & TUIC preserve original domain as sni
        let anytls_nodes = parse_nodes_from_yaml(
            "- {name: AnyTLS-01, type: anytls, server: any.example.com, port: 443, password: pass}",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        let anytls_ip = replace_node_server_with_ip(&anytls_nodes[0], "198.51.100.77");
        let anytls_map = parse_map(&anytls_ip.raw_yaml).unwrap();
        assert_eq!(
            Some("any.example.com".to_string()),
            val_to_string(anytls_map.get("sni"))
        );

        // 3. VMess TLS + H2 preserves servername and h2-opts.host
        let vmess_h2 = parse_nodes_from_yaml(
            "- name: VMess-H2\n  type: vmess\n  server: h2.example.com\n  port: 443\n  uuid: 11111111-2222-3333-4444-555555555555\n  alterId: 0\n  cipher: auto\n  tls: true\n  network: h2\n  h2-opts:\n    path: /h2",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        let vmess_ip = replace_node_server_with_ip(&vmess_h2[0], "203.0.113.55");
        let vmess_map = parse_map(&vmess_ip.raw_yaml).unwrap();
        assert_eq!(
            Some("h2.example.com".to_string()),
            val_to_string(vmess_map.get("servername"))
        );
        let h2_opts = value_to_map(vmess_map.get("h2-opts").unwrap()).unwrap();
        let h2_hosts = h2_opts.get("host").unwrap().as_sequence().unwrap();
        assert_eq!(
            Some("h2.example.com".to_string()),
            val_to_string(h2_hosts.first())
        );

        // 4. Shadowsocks obfs plugin preserves plugin-opts.host
        let ss_obfs = parse_nodes_from_yaml(
            "- name: SS-Obfs\n  type: ss\n  server: obfs.example.com\n  port: 8388\n  cipher: aes-256-gcm\n  password: pwd\n  plugin: obfs\n  plugin-opts:\n    mode: tls",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        let ss_ip = replace_node_server_with_ip(&ss_obfs[0], "198.51.100.99");
        let ss_map = parse_map(&ss_ip.raw_yaml).unwrap();
        let plugin_opts = value_to_map(ss_map.get("plugin-opts").unwrap()).unwrap();
        assert_eq!(
            Some("obfs.example.com".to_string()),
            val_to_string(plugin_opts.get("host"))
        );

        // 5. Renaming node updates deterministic ID cleanly
        let renamed = update_node_basic_fields(
            &ss_ip,
            "SS-Obfs-Renamed",
            &ss_ip.server,
            ss_ip.port,
            ss_ip.udp,
            None,
        );
        assert_eq!(deterministic_node_id("SS-Obfs-Renamed"), renamed.id);
        assert_ne!(ss_ip.id, renamed.id);
        assert_eq!(
            Some("obfs.example.com".to_string()),
            renamed.original_domain
        );
    }

    #[test]
    fn bidirectional_domain_ip_conversion_preservation_and_clean_yaml_compilation() {
        let mut profile = split_config(SAMPLE_CLASH_YAML, "双向转换测试", "").expect("split");
        let hk_orig = profile
            .proxies
            .iter()
            .find(|n| n.name == "香港 IPLC 01")
            .expect("hk node")
            .clone();
        assert_eq!("hk01.example.com", hk_orig.server);
        assert_eq!(None, hk_orig.original_domain);

        // 1. Domain -> IP #1 (1.1.1.1) -> IP #2 (1.0.0.1) preserves original_domain
        let ip1 = replace_node_server_with_ip(&hk_orig, "1.1.1.1");
        assert_eq!("1.1.1.1", ip1.server);
        assert_eq!(Some("hk01.example.com".to_string()), ip1.original_domain);

        // JSON wire format uses camelCase `originalDomain`
        let wire_json = serde_json::to_value(&ip1).expect("serialize ProxyNode");
        assert_eq!(
            serde_json::Value::String("hk01.example.com".to_string()),
            wire_json["originalDomain"]
        );

        let ip2 = replace_node_server_with_ip(&ip1, "1.0.0.1");
        assert_eq!("1.0.0.1", ip2.server);
        assert_eq!(Some("hk01.example.com".to_string()), ip2.original_domain);

        // 2. Rename & relay bind via update_node_basic_fields keep original_domain while server is IP
        let renamed = update_node_basic_fields(
            &ip2,
            "香港 IPLC 01 · 优选",
            &ip2.server,
            ip2.port,
            ip2.udp,
            Some("♻️ 自动测速".to_string()),
        );
        assert_eq!("香港 IPLC 01 · 优选", renamed.name);
        assert_eq!("1.0.0.1", renamed.server);
        assert_eq!(
            Some("hk01.example.com".to_string()),
            renamed.original_domain
        );

        // 3. Copy, pool build, compose, deduplicate, and pool sync all preserve original_domain
        let blank_target = create_blank_profile("目标配置", true);
        let (with_copy, copied_node) =
            copy_node_to_profile(&blank_target, &renamed, &["🚀 节点选择".to_string()]);
        assert_eq!(
            Some("hk01.example.com".to_string()),
            copied_node.original_domain
        );
        let deduped = deduplicate_nodes(&[copied_node.clone(), copied_node.clone()]);
        assert_eq!(2, deduped.len());
        assert_eq!(
            Some("hk01.example.com".to_string()),
            deduped[1].original_domain
        );

        profile.proxies[0] = renamed.clone();
        let pool = build_global_node_pool(std::slice::from_ref(&profile));
        let pool_hk = pool
            .iter()
            .find(|p| p.node.name == "香港 IPLC 01 · 优选")
            .expect("pool hk");
        assert_eq!(
            Some("hk01.example.com".to_string()),
            pool_hk.node.original_domain
        );

        let composed = compose_custom_profile(
            "撮合测试",
            &with_copy,
            true,
            true,
            &[],
            std::slice::from_ref(pool_hk),
            &HashSet::new(),
        );
        assert_eq!(
            Some("hk01.example.com".to_string()),
            composed.proxies[0].original_domain
        );

        // 4. compile_config NEVER leaks originalDomain / original_domain into Clash YAML
        let mut polluted = renamed.clone();
        polluted.raw_yaml.push_str("originalDomain: hk01.example.com\noriginal_domain: hk01.example.com\n");
        profile.proxies[0] = polluted;
        let compiled_yaml = compile_config(&profile);
        assert!(!compiled_yaml.contains("originalDomain"));
        assert!(!compiled_yaml.contains("original_domain"));
        assert!(!compiled_yaml.contains("original-domain"));

        // 5. Manually editing server to a new domain clears original_domain
        let edited_to_domain = update_node_basic_fields(
            &renamed,
            &renamed.name,
            "manual-new.example.com",
            renamed.port,
            renamed.udp,
            renamed.dialer_proxy.clone(),
        );
        assert_eq!("manual-new.example.com", edited_to_domain.server);
        assert_eq!(None, edited_to_domain.original_domain);
        assert!(restore_node_domain(&edited_to_domain).is_none());

        // 6. restore_node_domain restores exact original domain in server & raw_yaml and clears original_domain
        let restored = restore_node_domain(&renamed).expect("restorable");
        assert_eq!("hk01.example.com", restored.server);
        assert_eq!(None, restored.original_domain);
        assert_eq!(deterministic_node_id(&renamed.name), restored.id);
        let restored_map = parse_map(&restored.raw_yaml).expect("valid restored yaml");
        assert_eq!(
            Some("hk01.example.com".to_string()),
            val_to_string(restored_map.get("server"))
        );
    }

    #[test]
    fn smart_group_include_all_providers_and_proxy_provider_merge_work() {
        let base = create_blank_profile("基底", true);
        let donor_yaml = r#"proxy-providers:
  AirportA:
    type: http
    url: https://example.com/a.yaml
    path: ./providers/a.yaml
  AirportB:
    type: http
    url: https://example.com/b.yaml
    path: ./providers/b.yaml
proxies:
  - name: "Fallback-Node"
    type: trojan
    server: fb.example.com
    port: 443
    password: pwd
proxy-groups:
  - name: "🧠 智能选择"
    type: smart
    url: https://www.gstatic.com/generate_204
    interval: 180
    use:
      - AirportA
  - name: "🌐 全Provider"
    type: url-test
    include-all-providers: true
rules:
  - MATCH,DIRECT
"#;
        let donor = split_config(donor_yaml, "Provider源", "").expect("donor");

        // smart + include-all-providers do not inject DIRECT
        let smart_g = donor.proxy_groups.iter().find(|g| g.name == "🧠 智能选择").unwrap();
        assert_eq!("smart", smart_g.group_type);
        let built_smart = build_proxy_group(
            None,
            &smart_g.name,
            &smart_g.group_type,
            Vec::new(),
            smart_g.url.clone(),
            smart_g.interval,
            Some(&smart_g.raw_yaml),
            true,
        );
        assert!(built_smart.proxies.is_empty());
        assert_eq!(Some(180), built_smart.interval);

        let all_prov_g = donor.proxy_groups.iter().find(|g| g.name == "🌐 全Provider").unwrap();
        assert!(all_prov_g.proxies.is_empty());

        // compose merges only referenced AirportA when importing 🧠 智能选择
        let composed = compose_custom_profile(
            "撮合Provider",
            &base,
            true,
            true,
            &[DonorSelection {
                donor_profile: donor.clone(),
                selected_group_names: ["🧠 智能选择".to_string()].into_iter().collect(),
                selected_rule_ids: HashSet::new(),
            }],
            &[],
            &HashSet::new(),
        );
        let composed_base = parse_map(&composed.base_config_yaml).unwrap();
        let pp = value_to_map(composed_base.get("proxy-providers").unwrap()).unwrap();
        assert!(pp.contains_key("AirportA"));
        assert!(!pp.contains_key("AirportB"));

        // mixin with include-all-providers merges remaining AirportB too
        let (mixed, added_groups, _, added_pp) = mixin_from_donor(
            &composed,
            &donor,
            &["🌐 全Provider".to_string()].into_iter().collect(),
            &HashSet::new(),
            false,
        );
        assert_eq!(1, added_groups);
        assert_eq!(1, added_pp);
        let mixed_base = parse_map(&mixed.base_config_yaml).unwrap();
        let mixed_pp = value_to_map(mixed_base.get("proxy-providers").unwrap()).unwrap();
        assert!(mixed_pp.contains_key("AirportA"));
        assert!(mixed_pp.contains_key("AirportB"));
    }

    #[test]
    fn replace_node_server_with_ip_handles_http_xhttp_httpupgrade_and_wireguard_peers() {
        let http_node = parse_nodes_from_yaml(
            "- name: VMess-HTTP\n  type: vmess\n  server: http.example.com\n  port: 80\n  uuid: 11111111-2222-3333-4444-555555555555\n  alterId: 0\n  cipher: auto\n  network: http\n  http-opts:\n    path:\n      - /",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        let http_ip = replace_node_server_with_ip(&http_node[0], "203.0.113.10");
        let http_map = parse_map(&http_ip.raw_yaml).unwrap();
        let http_opts = value_to_map(http_map.get("http-opts").unwrap()).unwrap();
        let http_headers = value_to_map(http_opts.get("headers").unwrap()).unwrap();
        let host_seq = http_headers.get("Host").unwrap().as_sequence().unwrap();
        assert_eq!(Some("http.example.com".to_string()), val_to_string(host_seq.first()));

        let xhttp_node = parse_nodes_from_yaml(
            "- name: VLESS-XHTTP\n  type: vless\n  server: xhttp.example.com\n  port: 443\n  uuid: 11111111-2222-3333-4444-555555555555\n  tls: true\n  network: xhttp\n  xhttp-opts:\n    path: /x\n    mode: auto",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        let xhttp_ip = replace_node_server_with_ip(&xhttp_node[0], "203.0.113.11");
        let xhttp_map = parse_map(&xhttp_ip.raw_yaml).unwrap();
        let xhttp_opts = value_to_map(xhttp_map.get("xhttp-opts").unwrap()).unwrap();
        assert_eq!(Some("xhttp.example.com".to_string()), val_to_string(xhttp_opts.get("host")));

        let hu_node = parse_nodes_from_yaml(
            "- name: VLESS-HU\n  type: vless\n  server: hu.example.com\n  port: 443\n  uuid: 11111111-2222-3333-4444-555555555555\n  tls: true\n  network: httpupgrade\n  ws-opts:\n    path: /hu",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        let hu_ip = replace_node_server_with_ip(&hu_node[0], "203.0.113.12");
        let hu_map = parse_map(&hu_ip.raw_yaml).unwrap();
        let ws_opts = value_to_map(hu_map.get("ws-opts").unwrap()).unwrap();
        let ws_headers = value_to_map(ws_opts.get("headers").unwrap()).unwrap();
        assert_eq!(Some("hu.example.com".to_string()), val_to_string(ws_headers.get("Host")));

        let wg_node = parse_nodes_from_yaml(
            "- name: WG-Peer\n  type: wireguard\n  server: wg.example.com\n  port: 51820\n  ip: 10.0.0.2\n  private-key: priv==\n  peers:\n    - server: wg.example.com\n      port: 51820\n      public-key: pub==",
            NodeSource::Custom,
            None,
        )
        .unwrap();
        let wg_ip = replace_node_server_with_ip(&wg_node[0], "198.51.100.77");
        assert_eq!("198.51.100.77", wg_ip.server);
        let wg_map = parse_map(&wg_ip.raw_yaml).unwrap();
        let peer0 = value_to_map(&wg_map.get("peers").unwrap().as_sequence().unwrap()[0]).unwrap();
        assert_eq!(Some("198.51.100.77".to_string()), val_to_string(peer0.get("server")));

        let wg_restored = restore_node_domain(&wg_ip).unwrap();
        assert_eq!("wg.example.com", wg_restored.server);
        let wg_r_map = parse_map(&wg_restored.raw_yaml).unwrap();
        let r_peer0 = value_to_map(&wg_r_map.get("peers").unwrap().as_sequence().unwrap()[0]).unwrap();
        assert_eq!(Some("wg.example.com".to_string()), val_to_string(r_peer0.get("server")));
    }
}
