use axum::{
    extract::{ConnectInfo, Path, Query, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::Deserialize;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::{oneshot, Mutex};

#[derive(Debug, Clone)]
pub struct ResolvedSubscription {
    pub profile_name: String,
    pub yaml_content: String,
    pub subscription_userinfo: String,
}

#[derive(Debug, Clone)]
pub struct SubAuthPolicy {
    pub lan_share: bool,
    pub lan_token: String,
}

pub trait SubscriptionProvider: Send + Sync + 'static {
    fn auth_policy(&self) -> SubAuthPolicy;
    fn resolve_active(&self) -> Option<ResolvedSubscription>;
    fn resolve_by_key(&self, key: &str) -> Option<ResolvedSubscription>;
}

#[derive(Clone)]
struct ServerAppState {
    provider: Arc<dyn SubscriptionProvider>,
}

#[derive(Debug, Deserialize, Default)]
struct SubQuery {
    #[serde(default)]
    token: Option<String>,
}

fn is_loopback_peer(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6
                    .to_ipv4_mapped()
                    .map(|v4| v4.is_loopback())
                    .unwrap_or(false)
        }
    }
}

fn check_request_authorized(peer_ip: IpAddr, policy: &SubAuthPolicy, query: &SubQuery) -> bool {
    if is_loopback_peer(peer_ip) {
        return true;
    }
    if !policy.lan_share || policy.lan_token.trim().is_empty() {
        return false;
    }
    match query.token.as_deref() {
        Some(tok) => tok == policy.lan_token.as_str(),
        None => false,
    }
}

fn build_yaml_response(sub: ResolvedSubscription) -> Response {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/yaml; charset=utf-8"),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store, no-cache, must-revalidate"),
    );
    headers.insert(
        HeaderName::from_static("profile-update-interval"),
        HeaderValue::from_static("24"),
    );

    let clean_ascii: String = sub
        .profile_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let ascii_stem = if clean_ascii.trim_matches('_').is_empty() {
        "configbox".to_string()
    } else {
        clean_ascii
    };
    let encoded_utf8 =
        utf8_percent_encode(&format!("{}.yaml", sub.profile_name), NON_ALPHANUMERIC).to_string();
    let disposition = format!(
        "attachment; filename=\"{ascii_stem}.yaml\"; filename*=UTF-8''{encoded_utf8}"
    );
    if let Ok(val) = HeaderValue::from_str(&disposition) {
        headers.insert(header::CONTENT_DISPOSITION, val);
    }

    let encoded_title = utf8_percent_encode(&sub.profile_name, NON_ALPHANUMERIC).to_string();
    if let Ok(val) = HeaderValue::from_str(&encoded_title) {
        headers.insert(HeaderName::from_static("profile-title"), val);
    }

    let userinfo = sub.subscription_userinfo.trim();
    if !userinfo.is_empty() {
        if let Ok(val) = HeaderValue::from_str(userinfo) {
            headers.insert(HeaderName::from_static("subscription-userinfo"), val);
        }
    }

    (StatusCode::OK, headers, sub.yaml_content).into_response()
}

async fn handle_health() -> impl IntoResponse {
    (StatusCode::OK, "ok")
}

async fn handle_active(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(query): Query<SubQuery>,
    State(state): State<ServerAppState>,
) -> Response {
    let policy = state.provider.auth_policy();
    if !check_request_authorized(addr.ip(), &policy, &query) {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }
    match state.provider.resolve_active() {
        Some(sub) => build_yaml_response(sub),
        None => (StatusCode::NOT_FOUND, "No active profile").into_response(),
    }
}

async fn handle_profile_by_id(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(raw_id): Path<String>,
    Query(query): Query<SubQuery>,
    State(state): State<ServerAppState>,
) -> Response {
    let policy = state.provider.auth_policy();
    if !check_request_authorized(addr.ip(), &policy, &query) {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }

    let decoded = percent_encoding::percent_decode_str(&raw_id)
        .decode_utf8_lossy()
        .trim()
        .to_string();

    if decoded == "active" || decoded == "active.yaml" {
        return match state.provider.resolve_active() {
            Some(sub) => build_yaml_response(sub),
            None => (StatusCode::NOT_FOUND, "No active profile").into_response(),
        };
    }

    match state.provider.resolve_by_key(&decoded) {
        Some(sub) => build_yaml_response(sub),
        None => (StatusCode::NOT_FOUND, format!("Profile not found: {decoded}")).into_response(),
    }
}

struct RunningInstance {
    port: u16,
    lan_share: bool,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

pub struct SubServerController {
    inner: Mutex<Option<RunningInstance>>,
    running_flag: Arc<AtomicBool>,
}

impl SubServerController {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
            running_flag: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn is_running(&self) -> bool {
        self.running_flag.load(Ordering::Relaxed)
    }

    pub async fn restart_or_ensure(
        &self,
        port: u16,
        lan_share: bool,
        provider: Arc<dyn SubscriptionProvider>,
    ) -> Result<(), String> {
        let mut guard = self.inner.lock().await;

        if let Some(existing) = guard.as_ref() {
            if existing.port == port && existing.lan_share == lan_share && self.is_running() {
                return Ok(());
            }
        }

        if let Some(mut old) = guard.take() {
            if let Some(tx) = old.shutdown_tx.take() {
                let _ = tx.send(());
            }
            self.running_flag.store(false, Ordering::Relaxed);
            tokio::time::sleep(Duration::from_millis(35)).await;
        }

        let bind_ip = if lan_share {
            IpAddr::V4(Ipv4Addr::UNSPECIFIED)
        } else {
            IpAddr::V4(Ipv4Addr::LOCALHOST)
        };
        let bind_addr = SocketAddr::new(bind_ip, port);

        let mut last_err = None;
        let mut bound_listener = None;
        for _ in 0..5 {
            match TcpListener::bind(bind_addr).await {
                Ok(l) => {
                    bound_listener = Some(l);
                    break;
                }
                Err(e) => {
                    last_err = Some(e);
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            }
        }

        let listener = bound_listener.ok_or_else(|| {
            format!(
                "本地订阅端口 {port} 绑定失败: {}",
                last_err
                    .map(|e| e.to_string())
                    .unwrap_or_else(|| "未知错误".to_string())
            )
        })?;

        let app_state = ServerAppState { provider };
        let router = Router::new()
            .route("/health", get(handle_health))
            .route("/sub/active", get(handle_active))
            .route("/sub/active.yaml", get(handle_active))
            .route("/sub/:id", get(handle_profile_by_id))
            .with_state(app_state);

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let flag = self.running_flag.clone();
        flag.store(true, Ordering::Relaxed);

        tokio::spawn(async move {
            let svc = router.into_make_service_with_connect_info::<SocketAddr>();
            let _ = axum::serve(listener, svc)
                .with_graceful_shutdown(async move {
                    let _ = shutdown_rx.await;
                })
                .await;
            flag.store(false, Ordering::Relaxed);
        });

        *guard = Some(RunningInstance {
            port,
            lan_share,
            shutdown_tx: Some(shutdown_tx),
        });

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_loopback_and_lan_auth_policy() {
        let policy_closed = SubAuthPolicy {
            lan_share: false,
            lan_token: "secret123".to_string(),
        };
        let empty_q = SubQuery { token: None };
        let valid_q = SubQuery {
            token: Some("secret123".to_string()),
        };
        let wrong_q = SubQuery {
            token: Some("wrong".to_string()),
        };

        // Loopback ALWAYS allowed even without token and when lan_share == false
        assert!(check_request_authorized(
            "127.0.0.1".parse().unwrap(),
            &policy_closed,
            &empty_q
        ));
        assert!(check_request_authorized(
            "::1".parse().unwrap(),
            &policy_closed,
            &empty_q
        ));

        // LAN rejected when lan_share == false even with valid token
        assert!(!check_request_authorized(
            "192.168.1.50".parse().unwrap(),
            &policy_closed,
            &valid_q
        ));

        let policy_open = SubAuthPolicy {
            lan_share: true,
            lan_token: "secret123".to_string(),
        };
        assert!(!check_request_authorized(
            "192.168.1.50".parse().unwrap(),
            &policy_open,
            &empty_q
        ));
        assert!(!check_request_authorized(
            "192.168.1.50".parse().unwrap(),
            &policy_open,
            &wrong_q
        ));
        assert!(check_request_authorized(
            "192.168.1.50".parse().unwrap(),
            &policy_open,
            &valid_q
        ));
    }
}
