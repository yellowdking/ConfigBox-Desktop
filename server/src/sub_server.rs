use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use std::sync::Arc;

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

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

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
    async fn test_sub_routes_active_and_by_id() {
        let app = sub_routes(Arc::new(DummyProvider));
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind ephemeral localhost port");
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let base = format!("http://{addr}");
        let active_resp = client
            .get(format!("{base}/sub/active.yaml"))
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
            .get(format!("{base}/sub/prof_01.yaml"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(by_id_body, active_body);

        handle.abort();
    }
}
