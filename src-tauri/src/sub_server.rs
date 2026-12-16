use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{
    atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering},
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

pub trait SubscriptionProvider: Send + Sync + 'static {
    fn resolve_active(&self) -> Option<ResolvedSubscription>;
    fn resolve_by_key(&self, key: &str) -> Option<ResolvedSubscription>;
}

#[derive(Clone)]
struct ServerAppState {
    provider: Arc<dyn SubscriptionProvider>,
}

fn with_cors(mut resp: Response) -> Response {
    resp.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    resp.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    resp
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
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        HeaderValue::from_static("*"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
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

async fn handle_health() -> Response {
    with_cors((StatusCode::OK, "ok").into_response())
}

async fn handle_active(State(state): State<ServerAppState>) -> Response {
    match state.provider.resolve_active() {
        Some(sub) => build_yaml_response(sub),
        None => with_cors((StatusCode::NOT_FOUND, "No active profile").into_response()),
    }
}

async fn handle_profile_by_id(
    Path(raw_id): Path<String>,
    State(state): State<ServerAppState>,
) -> Response {
    let decoded = percent_encoding::percent_decode_str(&raw_id)
        .decode_utf8_lossy()
        .trim()
        .to_string();

    if decoded == "active" || decoded == "active.yaml" || decoded == "active.yml" {
        return match state.provider.resolve_active() {
            Some(sub) => build_yaml_response(sub),
            None => with_cors((StatusCode::NOT_FOUND, "No active profile").into_response()),
        };
    }

    match state.provider.resolve_by_key(&decoded) {
        Some(sub) => build_yaml_response(sub),
        None => with_cors(
            (StatusCode::NOT_FOUND, format!("Profile not found: {decoded}")).into_response(),
        ),
    }
}

pub fn sub_routes(provider: Arc<dyn SubscriptionProvider>) -> Router {
    let app_state = ServerAppState { provider };
    Router::new()
        .route("/health", get(handle_health))
        .route("/healthz", get(handle_health))
        .route("/sub/active", get(handle_active))
        .route("/sub/active.yaml", get(handle_active))
        .route("/sub/:id", get(handle_profile_by_id))
        .with_state(app_state)
}

struct RunningInstance {
    port: u16,
    shutdown_tx: Option<oneshot::Sender<()>>,
}

pub struct SubServerController {
    inner: Mutex<Option<RunningInstance>>,
    running_flag: Arc<AtomicBool>,
    bound_port: Arc<AtomicU16>,
    generation: Arc<AtomicU64>,
}

impl Default for SubServerController {
    fn default() -> Self {
        Self::new()
    }
}

impl SubServerController {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
            running_flag: Arc::new(AtomicBool::new(false)),
            bound_port: Arc::new(AtomicU16::new(17890)),
            generation: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn is_running(&self) -> bool {
        self.running_flag.load(Ordering::SeqCst)
    }

    pub fn bound_port(&self) -> u16 {
        self.bound_port.load(Ordering::SeqCst)
    }

    pub async fn stop(&self) {
        let mut guard = self.inner.lock().await;
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.running_flag.store(false, Ordering::SeqCst);
        if let Some(mut old) = guard.take() {
            if let Some(tx) = old.shutdown_tx.take() {
                let _ = tx.send(());
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    }

    pub async fn start_or_restart(
        &self,
        port: u16,
        provider: Arc<dyn SubscriptionProvider>,
    ) -> Result<u16, String> {
        let mut guard = self.inner.lock().await;

        if port != 0 {
            if let Some(existing) = guard.as_ref() {
                if existing.port == port && self.is_running() {
                    return Ok(existing.port);
                }
            }
        }

        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Some(mut old) = guard.take() {
            if let Some(tx) = old.shutdown_tx.take() {
                let _ = tx.send(());
            }
            self.running_flag.store(false, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(35)).await;
        }

        let (listener, actual_port) = bind_with_fallback(port).await?;

        let router = sub_routes(provider);

        let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();
        let my_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let gen_ref = self.generation.clone();
        let flag = self.running_flag.clone();

        self.bound_port.store(actual_port, Ordering::SeqCst);
        flag.store(true, Ordering::SeqCst);

        tokio::spawn(async move {
            let svc = router.into_make_service();
            let _ = axum::serve(listener, svc)
                .with_graceful_shutdown(async move {
                    let _ = shutdown_rx.await;
                })
                .await;
            if gen_ref.load(Ordering::SeqCst) == my_gen {
                flag.store(false, Ordering::SeqCst);
            }
        });

        *guard = Some(RunningInstance {
            port: actual_port,
            shutdown_tx: Some(shutdown_tx),
        });

        Ok(actual_port)
    }
}

pub async fn bind_with_fallback(preferred_port: u16) -> Result<(TcpListener, u16), String> {
    if preferred_port == 0 {
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut last_err = None;
        for _ in 0..3 {
            match TcpListener::bind(addr).await {
                Ok(listener) => {
                    let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
                    return Ok((listener, port));
                }
                Err(e) => {
                    last_err = Some(e);
                    tokio::time::sleep(Duration::from_millis(30)).await;
                }
            }
        }
        return Err(format!(
            "本地订阅端口绑定失败: {}",
            last_err
                .map(|e| e.to_string())
                .unwrap_or_else(|| "未知错误".to_string())
        ));
    }

    let end_port = preferred_port.saturating_add(15);
    let mut last_err = None;
    for candidate in preferred_port..=end_port {
        if candidate == 0 {
            continue;
        }
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), candidate);
        let attempts = if candidate == preferred_port { 3 } else { 1 };
        for attempt in 0..attempts {
            match TcpListener::bind(addr).await {
                Ok(listener) => {
                    let actual = listener.local_addr().map(|a| a.port()).unwrap_or(candidate);
                    return Ok((listener, actual));
                }
                Err(e) => {
                    last_err = Some(e);
                    if attempt + 1 < attempts {
                        tokio::time::sleep(Duration::from_millis(40)).await;
                    }
                }
            }
        }
    }

    Err(format!(
        "本地订阅端口 {preferred_port}..{end_port} 绑定失败: {}",
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "未知错误".to_string())
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct DummyProvider;

    impl SubscriptionProvider for DummyProvider {
        fn resolve_active(&self) -> Option<ResolvedSubscription> {
            Some(ResolvedSubscription {
                profile_name: "主力配置".to_string(),
                yaml_content: "mixed-port: 7890\nproxies: []\n".to_string(),
                subscription_userinfo: String::new(),
            })
        }

        fn resolve_by_key(&self, key: &str) -> Option<ResolvedSubscription> {
            let stem = key.trim_end_matches(".yaml").trim_end_matches(".yml");
            if stem == "prof_01" || stem == "主力配置" {
                self.resolve_active()
            } else {
                None
            }
        }
    }

    #[tokio::test]
    async fn test_local_sub_server_start_routes_and_stop() {
        let ctrl = SubServerController::new();
        assert!(!ctrl.is_running());

        let port = ctrl
            .start_or_restart(0, Arc::new(DummyProvider))
            .await
            .expect("bind ephemeral localhost port");
        assert!(ctrl.is_running());
        assert!(port > 0);

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let active_resp = client
            .get(format!("http://127.0.0.1:{port}/sub/active.yaml"))
            .send()
            .await
            .unwrap();
        assert_eq!(
            active_resp
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
        let active_body = active_resp.text().await.unwrap();
        assert!(active_body.contains("mixed-port: 7890"));

        let by_id_body = client
            .get(format!("http://127.0.0.1:{port}/sub/prof_01.yaml"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(by_id_body, active_body);

        ctrl.stop().await;
        assert!(!ctrl.is_running());
    }

    #[tokio::test]
    async fn test_bind_with_fallback_skips_occupied_port() {
        let blocker = TcpListener::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0))
            .await
            .unwrap();
        let occupied = blocker.local_addr().unwrap().port();
        if occupied > u16::MAX - 15 {
            return;
        }

        let ctrl = SubServerController::new();
        let bound = ctrl
            .start_or_restart(occupied, Arc::new(DummyProvider))
            .await
            .expect("falls back to next free port");
        assert!(bound > occupied && bound <= occupied.saturating_add(15));
        assert!(ctrl.is_running());

        ctrl.stop().await;
        drop(blocker);
    }
}
