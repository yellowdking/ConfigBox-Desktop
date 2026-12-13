use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn new_short_id() -> String {
    let simple = Uuid::new_v4().simple().to_string();
    simple[..8].to_string()
}

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum NodeSource {
    Subscription,
    Custom,
}

impl Default for NodeSource {
    fn default() -> Self {
        Self::Subscription
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProfileMeta {
    pub id: String,
    pub name: String,
    pub subscription_url: String,
    pub alias: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub node_count: usize,
    pub group_count: usize,
    pub rule_count: usize,
    pub relay_bound_count: usize,
    pub subscription_count: usize,
    pub is_composed: bool,
    pub base_profile_name: String,
    pub subscription_userinfo: String,
}

impl Default for ProfileMeta {
    fn default() -> Self {
        let now = now_millis();
        Self {
            id: new_short_id(),
            name: String::new(),
            subscription_url: String::new(),
            alias: String::new(),
            created_at: now,
            updated_at: now,
            node_count: 0,
            group_count: 0,
            rule_count: 0,
            relay_bound_count: 0,
            subscription_count: 0,
            is_composed: false,
            base_profile_name: String::new(),
            subscription_userinfo: String::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct NodeSubscription {
    pub id: String,
    pub name: String,
    pub url: String,
    pub name_prefix: String,
    pub auto_add_to_groups: Vec<String>,
    pub last_updated_at: i64,
    pub node_count: usize,
    pub userinfo: String,
}

impl Default for NodeSubscription {
    fn default() -> Self {
        Self {
            id: new_short_id(),
            name: String::new(),
            url: String::new(),
            name_prefix: String::new(),
            auto_add_to_groups: Vec::new(),
            last_updated_at: 0,
            node_count: 0,
            userinfo: String::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProxyNode {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub proxy_type: String,
    pub server: String,
    pub port: u16,
    pub udp: bool,
    pub dialer_proxy: Option<String>,
    pub source: NodeSource,
    pub subscription_id: Option<String>,
    pub origin_profile_id: Option<String>,
    pub origin_profile_name: Option<String>,
    #[serde(default)]
    pub original_domain: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub raw_yaml: String,
}

impl Default for ProxyNode {
    fn default() -> Self {
        Self {
            id: new_short_id(),
            name: String::new(),
            proxy_type: String::new(),
            server: String::new(),
            port: 443,
            udp: true,
            dialer_proxy: None,
            source: NodeSource::Subscription,
            subscription_id: None,
            origin_profile_id: None,
            origin_profile_name: None,
            original_domain: None,
            tags: Vec::new(),
            raw_yaml: String::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct GlobalPoolNode {
    pub key: String,
    pub node: ProxyNode,
    pub origin_profile_id: String,
    pub origin_profile_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct DonorSelection {
    pub donor_profile: SplitProfile,
    pub selected_group_names: HashSet<String>,
    pub selected_rule_ids: HashSet<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ProxyGroupEntry {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub group_type: String,
    pub proxies: Vec<String>,
    pub url: Option<String>,
    pub interval: Option<u32>,
    pub raw_yaml: String,
    pub enabled: bool,
    #[serde(default)]
    pub include_all_nodes: bool,
    #[serde(default)]
    pub filter_regex: String,
    #[serde(default)]
    pub exclude_regex: String,
    #[serde(default)]
    pub dialer_proxy_group: Option<String>,
}

impl Default for ProxyGroupEntry {
    fn default() -> Self {
        Self {
            id: new_short_id(),
            name: String::new(),
            group_type: "select".to_string(),
            proxies: Vec::new(),
            url: None,
            interval: None,
            raw_yaml: String::new(),
            enabled: true,
            include_all_nodes: false,
            filter_regex: String::new(),
            exclude_regex: String::new(),
            dialer_proxy_group: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RuleEntry {
    pub id: String,
    #[serde(rename = "type")]
    pub rule_type: String,
    pub payload: String,
    pub target: String,
    pub no_resolve: bool,
    pub enabled: bool,
}

impl Default for RuleEntry {
    fn default() -> Self {
        Self {
            id: new_short_id(),
            rule_type: String::new(),
            payload: String::new(),
            target: String::new(),
            no_resolve: false,
            enabled: true,
        }
    }
}

impl RuleEntry {
    pub fn new(rule_type: &str, payload: &str, target: &str, no_resolve: bool) -> Self {
        Self {
            id: new_short_id(),
            rule_type: rule_type.to_string(),
            payload: payload.to_string(),
            target: target.to_string(),
            no_resolve,
            enabled: true,
        }
    }

    pub fn to_clash_rule_string(&self) -> String {
        let mut out = String::from(self.rule_type.trim());
        let clean_payload = self.payload.trim();
        if !clean_payload.is_empty() {
            out.push(',');
            out.push_str(clean_payload);
        }
        let clean_target = self.target.trim();
        if !clean_target.is_empty() {
            out.push(',');
            out.push_str(clean_target);
        }
        if self.no_resolve {
            out.push_str(",no-resolve");
        }
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct SplitProfile {
    pub meta: ProfileMeta,
    pub base_config_yaml: String,
    pub proxies: Vec<ProxyNode>,
    pub proxy_groups: Vec<ProxyGroupEntry>,
    pub rules: Vec<RuleEntry>,
    pub rule_providers_yaml: String,
    pub node_subscriptions: Vec<NodeSubscription>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DesktopSettings {
    pub sub_port: u16,
    pub sub_running: bool,
    pub active_profile_id: String,
    #[serde(default)]
    pub active_output_id: String,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            sub_port: 17890,
            sub_running: true,
            active_profile_id: String::new(),
            active_output_id: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PoolSnapshot {
    pub profiles: Vec<ProfileMeta>,
    pub all_profiles: Vec<SplitProfile>,
    pub global_node_pool: Vec<GlobalPoolNode>,
    pub active_profile: Option<SplitProfile>,
    pub compiled_yaml: String,
    pub settings: DesktopSettings,
    pub sub_server_running: bool,
    pub sub_port: u16,
    pub data_dir: String,
}

// ============================================================================
// ConfigBox v2 Data Model (Global Node Library × Templates -> Outputs)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ExternalSubscription {
    pub id: String,
    pub name: String,
    pub url: String,
    pub name_prefix: String,
    pub tag: String,
    pub last_updated_at: i64,
    pub node_count: usize,
    pub userinfo: String,
}

impl Default for ExternalSubscription {
    fn default() -> Self {
        Self {
            id: new_short_id(),
            name: String::new(),
            url: String::new(),
            name_prefix: String::new(),
            tag: String::new(),
            last_updated_at: 0,
            node_count: 0,
            userinfo: String::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ConfigTemplate {
    pub id: String,
    pub name: String,
    pub base_config_yaml: String,
    pub proxy_groups: Vec<ProxyGroupEntry>,
    pub rules: Vec<RuleEntry>,
    pub rule_providers_yaml: String,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Default for ConfigTemplate {
    fn default() -> Self {
        let now = now_millis();
        Self {
            id: new_short_id(),
            name: String::new(),
            base_config_yaml: String::new(),
            proxy_groups: Vec::new(),
            rules: Vec::new(),
            rule_providers_yaml: String::new(),
            created_at: now,
            updated_at: now,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NodeSelectionMode {
    All,
    Tags,
    Manual,
}

impl Default for NodeSelectionMode {
    fn default() -> Self {
        Self::All
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GroupOrchestrationMode {
    Auto,
    Board,
}

impl Default for GroupOrchestrationMode {
    fn default() -> Self {
        Self::Auto
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OutputSubscription {
    pub id: String,
    pub name: String,
    pub alias: String,
    pub template_id: String,
    pub node_selection_mode: NodeSelectionMode,
    pub selected_tags: Vec<String>,
    pub selected_node_ids: Vec<String>,
    pub group_mode: GroupOrchestrationMode,
    pub custom_groups: Vec<ProxyGroupEntry>,
    pub override_base_yaml: String,
    pub extra_rules: Vec<RuleEntry>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Default for OutputSubscription {
    fn default() -> Self {
        let now = now_millis();
        Self {
            id: new_short_id(),
            name: String::new(),
            alias: String::new(),
            template_id: String::new(),
            node_selection_mode: NodeSelectionMode::All,
            selected_tags: Vec::new(),
            selected_node_ids: Vec::new(),
            group_mode: GroupOrchestrationMode::Auto,
            custom_groups: Vec::new(),
            override_base_yaml: String::new(),
            extra_rules: Vec::new(),
            created_at: now,
            updated_at: now,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkspaceData {
    pub schema_version: u32,
    pub nodes: Vec<ProxyNode>,
    pub external_subscriptions: Vec<ExternalSubscription>,
    pub templates: Vec<ConfigTemplate>,
    pub outputs: Vec<OutputSubscription>,
}

impl Default for WorkspaceData {
    fn default() -> Self {
        Self {
            schema_version: 2,
            nodes: Vec::new(),
            external_subscriptions: Vec::new(),
            templates: Vec::new(),
            outputs: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub nodes: Vec<ProxyNode>,
    pub external_subscriptions: Vec<ExternalSubscription>,
    pub templates: Vec<ConfigTemplate>,
    pub outputs: Vec<OutputSubscription>,
    pub active_output_id: String,
    pub compiled_yaml: String,
    pub compiled_node_counts: HashMap<String, usize>,
    pub settings: DesktopSettings,
    pub sub_server_running: bool,
    pub sub_port: u16,
    pub data_dir: String,
}
