use crate::models::{
    ConfigTemplate, ExternalSubscription, OutputSubscription, ProxyNode, WorkspaceSnapshot,
};
use crate::speedtest::SpeedtestRequest;
use crate::sub_server;
use crate::AppRuntime;
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Path, State},
    http::{header, HeaderValue, StatusCode, Uri},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, post},
    Json, Router,
};
use futures_util::stream;
use serde::Deserialize;
use serde_json::{json, Value};
use std::convert::Infallible;
use std::path::{Component, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;

#[derive(Clone)]
struct WebAppState {
    runtime: Arc<AppRuntime>,
    static_dir: PathBuf,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SelectOutputArgs {
    output_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportNodesRawArgs {
    raw_text: String,
    #[serde(default)]
    tags: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateGlobalNodeArgs {
    node: ProxyNode,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenameGlobalNodeArgs {
    node_id: String,
    new_name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NodeIdsArgs {
    node_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OrderedIdsArgs {
    ordered_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReorderByTagsArgs {
    tag_order: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchTagNodesArgs {
    node_ids: Vec<String>,
    tags: Vec<String>,
    mode: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchRenameNodesArgs {
    node_ids: Vec<String>,
    #[serde(default)]
    prefix: String,
    #[serde(default)]
    find_text: String,
    #[serde(default)]
    replace_text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchBindRelayArgs {
    node_ids: Vec<String>,
    #[serde(default)]
    entry_proxy: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolveDomainIpsArgs {
    domain: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConvertDomainToIpArgs {
    node_ids: Vec<String>,
    #[serde(default)]
    chosen_ip: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParseRawNodeYamlArgs {
    raw_yaml: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportNodesUrisArgs {
    nodes: Vec<ProxyNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PatchNodeRawYamlArgs {
    node: ProxyNode,
    name: String,
    server: String,
    port: u16,
    udp: bool,
    #[serde(default)]
    dialer_proxy: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertExternalSubArgs {
    sub: ExternalSubscription,
    #[serde(default)]
    fetch_now: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubIdArgs {
    sub_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteExternalSubArgs {
    sub_id: String,
    remove_nodes: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTemplatePresetArgs {
    preset_id: String,
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportTemplateYamlArgs {
    name: String,
    raw_yaml: String,
    also_import_nodes: bool,
    #[serde(default)]
    node_tag: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveTemplateArgs {
    template: ConfigTemplate,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DuplicateTemplateArgs {
    template_id: String,
    #[serde(default)]
    new_name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TemplateIdArgs {
    template_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportFullClashUrlArgs {
    url: String,
    #[serde(default)]
    name: Option<String>,
    also_create_template: bool,
    also_create_output: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OutputArgs {
    output: OutputSubscription,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OutputIdArgs {
    output_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NodesListArgs {
    nodes: Vec<ProxyNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunSpeedtestArgs {
    req: SpeedtestRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToggleSubServerArgs {
    running: bool,
    #[serde(default)]
    port: Option<u16>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenClashImportArgs {
    sub_url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncSetRelayModeArgs {
    mode: String,
    #[serde(default)]
    custom_uri: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncUnlockArgs {
    code: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncDeviceLabelArgs {
    label: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncPingArgs {
    #[serde(default)]
    draft_uri: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncApplyInboxArgs {
    item_id: String,
    import_mode: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncItemIdArgs {
    item_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncDeviceIdArgs {
    device_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncSendToDeviceArgs {
    device_id: String,
    delivery_mode: String,
    #[serde(default)]
    scope: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncStartPairArgs {
    mode: i32,
    include_relay: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncCodeOrUriArgs {
    code_or_uri: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncOneshotSendArgs {
    mode: i32,
    include_relay: bool,
    #[serde(default)]
    scope: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncApplyPreviewArgs {
    preview_id: String,
    import_mode: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncPreviewIdArgs {
    preview_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncSessionIdArgs {
    session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncSubmitSasArgs {
    session_id: String,
    sas_code: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncConfirmSasArgs {
    session_id: String,
    approved: bool,
}

fn parse_args<T: serde::de::DeserializeOwned>(params: Value) -> Result<T, String> {
    let normalized = if params.is_null() { json!({}) } else { params };
    serde_json::from_value::<T>(normalized).map_err(|e| format!("参数格式错误: {e}"))
}

fn to_json_value<T: serde::Serialize>(res: Result<T, String>) -> Result<Value, String> {
    let val = res?;
    serde_json::to_value(val).map_err(|e| format!("序列化响应失败: {e}"))
}

pub async fn dispatch_rpc(
    runtime: &Arc<AppRuntime>,
    cmd: &str,
    params: Value,
) -> Result<Value, String> {
    match cmd {
        "get_snapshot" => {
            let snap: WorkspaceSnapshot = runtime.cmd_get_snapshot().await?;
            serde_json::to_value(snap).map_err(|e| format!("序列化响应失败: {e}"))
        }
        "select_output" => {
            let a: SelectOutputArgs = parse_args(params)?;
            to_json_value(runtime.cmd_select_output(a.output_id).await)
        }
        "import_nodes_raw" => {
            let a: ImportNodesRawArgs = parse_args(params)?;
            to_json_value(runtime.cmd_import_nodes_raw(a.raw_text, a.tags).await)
        }
        "update_global_node" => {
            let a: UpdateGlobalNodeArgs = parse_args(params)?;
            to_json_value(runtime.cmd_update_global_node(a.node).await)
        }
        "rename_global_node" => {
            let a: RenameGlobalNodeArgs = parse_args(params)?;
            to_json_value(runtime.cmd_rename_global_node(a.node_id, a.new_name).await)
        }
        "delete_global_nodes" => {
            let a: NodeIdsArgs = parse_args(params)?;
            to_json_value(runtime.cmd_delete_global_nodes(a.node_ids).await)
        }
        "reorder_global_nodes" => {
            let a: OrderedIdsArgs = parse_args(params)?;
            to_json_value(runtime.cmd_reorder_global_nodes(a.ordered_ids).await)
        }
        "reorder_nodes_by_tags" => {
            let a: ReorderByTagsArgs = parse_args(params)?;
            to_json_value(runtime.cmd_reorder_nodes_by_tags(a.tag_order).await)
        }
        "batch_tag_nodes" => {
            let a: BatchTagNodesArgs = parse_args(params)?;
            to_json_value(runtime.cmd_batch_tag_nodes(a.node_ids, a.tags, a.mode).await)
        }
        "batch_rename_nodes" => {
            let a: BatchRenameNodesArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_batch_rename_nodes(a.node_ids, a.prefix, a.find_text, a.replace_text)
                    .await,
            )
        }
        "batch_bind_relay" => {
            let a: BatchBindRelayArgs = parse_args(params)?;
            to_json_value(runtime.cmd_batch_bind_relay(a.node_ids, a.entry_proxy).await)
        }
        "resolve_domain_ips" => {
            let a: ResolveDomainIpsArgs = parse_args(params)?;
            to_json_value(runtime.cmd_resolve_domain_ips(a.domain).await)
        }
        "convert_nodes_domain_to_ip" => {
            let a: ConvertDomainToIpArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_convert_nodes_domain_to_ip(a.node_ids, a.chosen_ip)
                    .await,
            )
        }
        "restore_nodes_domain" => {
            let a: NodeIdsArgs = parse_args(params)?;
            to_json_value(runtime.cmd_restore_nodes_domain(a.node_ids).await)
        }
        "parse_raw_node_yaml" => {
            let a: ParseRawNodeYamlArgs = parse_args(params)?;
            to_json_value(runtime.cmd_parse_raw_node_yaml(a.raw_yaml).await)
        }
        "export_nodes_uris" => {
            let a: ExportNodesUrisArgs = parse_args(params)?;
            to_json_value(runtime.cmd_export_nodes_uris(a.nodes).await)
        }
        "patch_node_raw_yaml" => {
            let a: PatchNodeRawYamlArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_patch_node_raw_yaml(a.node, a.name, a.server, a.port, a.udp, a.dialer_proxy)
                    .await,
            )
        }
        "upsert_external_subscription" => {
            let a: UpsertExternalSubArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_upsert_external_subscription(a.sub, a.fetch_now)
                    .await,
            )
        }
        "refresh_external_subscription" => {
            let a: SubIdArgs = parse_args(params)?;
            to_json_value(runtime.cmd_refresh_external_subscription(a.sub_id).await)
        }
        "refresh_all_external_subscriptions" => {
            to_json_value(runtime.cmd_refresh_all_external_subscriptions().await)
        }
        "delete_external_subscription" => {
            let a: DeleteExternalSubArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_delete_external_subscription(a.sub_id, a.remove_nodes)
                    .await,
            )
        }
        "create_template_from_preset" => {
            let a: CreateTemplatePresetArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_create_template_from_preset(a.preset_id, a.name)
                    .await,
            )
        }
        "import_template_yaml" => {
            let a: ImportTemplateYamlArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_import_template_yaml(
                        a.name,
                        a.raw_yaml,
                        a.also_import_nodes,
                        a.node_tag,
                    )
                    .await,
            )
        }
        "save_template" => {
            let a: SaveTemplateArgs = parse_args(params)?;
            to_json_value(runtime.cmd_save_template(a.template).await)
        }
        "duplicate_template" => {
            let a: DuplicateTemplateArgs = parse_args(params)?;
            to_json_value(runtime.cmd_duplicate_template(a.template_id, a.new_name).await)
        }
        "delete_template" => {
            let a: TemplateIdArgs = parse_args(params)?;
            to_json_value(runtime.cmd_delete_template(a.template_id).await)
        }
        "import_full_clash_url" => {
            let a: ImportFullClashUrlArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_import_full_clash_url(
                        a.url,
                        a.name,
                        a.also_create_template,
                        a.also_create_output,
                    )
                    .await,
            )
        }
        "create_output" => {
            let a: OutputArgs = parse_args(params)?;
            to_json_value(runtime.cmd_create_output(a.output).await)
        }
        "update_output" => {
            let a: OutputArgs = parse_args(params)?;
            to_json_value(runtime.cmd_update_output(a.output).await)
        }
        "delete_output" => {
            let a: OutputIdArgs = parse_args(params)?;
            to_json_value(runtime.cmd_delete_output(a.output_id).await)
        }
        "reorder_outputs" => {
            let a: OrderedIdsArgs = parse_args(params)?;
            to_json_value(runtime.cmd_reorder_outputs(a.ordered_ids).await)
        }
        "compile_output_preview" => {
            let a: OutputIdArgs = parse_args(params)?;
            to_json_value(runtime.cmd_compile_output_preview(a.output_id).await)
        }
        "preview_compiled_output" => {
            let a: OutputArgs = parse_args(params)?;
            to_json_value(runtime.cmd_preview_compiled_output(a.output).await)
        }
        "reset_output_board_from_template" => {
            let a: OutputIdArgs = parse_args(params)?;
            to_json_value(runtime.cmd_reset_output_board_from_template(a.output_id).await)
        }
        "auto_group_output_by_region" => {
            let a: OutputIdArgs = parse_args(params)?;
            to_json_value(runtime.cmd_auto_group_output_by_region(a.output_id).await)
        }
        "test_nodes_latency" => {
            let a: NodesListArgs = parse_args(params)?;
            to_json_value(runtime.cmd_test_nodes_latency(a.nodes).await)
        }
        "run_nodes_speedtest" => {
            let a: RunSpeedtestArgs = parse_args(params)?;
            to_json_value(runtime.cmd_run_nodes_speedtest(a.req).await)
        }
        "cancel_nodes_speedtest" => to_json_value(runtime.cmd_cancel_nodes_speedtest().await),
        "toggle_sub_server" => {
            let a: ToggleSubServerArgs = parse_args(params)?;
            to_json_value(runtime.cmd_toggle_sub_server(a.running, a.port).await)
        }
        "open_clash_import" => {
            let a: OpenClashImportArgs = parse_args(params)?;
            to_json_value(runtime.cmd_open_clash_import(a.sub_url).await)
        }
        "open_data_dir" => to_json_value(runtime.cmd_open_data_dir().await),
        "sync_get_overview" => to_json_value(runtime.cmd_sync_get_overview().await),
        "sync_set_relay_mode" => {
            let a: SyncSetRelayModeArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_set_relay_mode(a.mode, a.custom_uri).await)
        }
        "sync_unlock_official_relay" => {
            let a: SyncUnlockArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_unlock_official_relay(a.code).await)
        }
        "sync_set_device_label" => {
            let a: SyncDeviceLabelArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_set_device_label(a.label).await)
        }
        "sync_ping_relay" => {
            let a: SyncPingArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_ping_relay(a.draft_uri).await)
        }
        "sync_list_inbox" => to_json_value(runtime.cmd_sync_list_inbox().await),
        "sync_start_watch_inbox" => to_json_value(runtime.cmd_sync_start_watch_inbox().await),
        "sync_stop_watch_inbox" => to_json_value(runtime.cmd_sync_stop_watch_inbox().await),
        "sync_apply_inbox_item" => {
            let a: SyncApplyInboxArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_sync_apply_inbox_item(a.item_id, a.import_mode)
                    .await,
            )
        }
        "sync_dismiss_inbox_item" => {
            let a: SyncItemIdArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_dismiss_inbox_item(a.item_id).await)
        }
        "sync_revoke_device" => {
            let a: SyncDeviceIdArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_revoke_device(a.device_id).await)
        }
        "sync_send_to_device" => {
            let a: SyncSendToDeviceArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_sync_send_to_device(a.device_id, a.delivery_mode, a.scope)
                    .await,
            )
        }
        "sync_start_pair" => {
            let a: SyncStartPairArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_start_pair(a.mode, a.include_relay).await)
        }
        "sync_accept_pair" => {
            let a: SyncCodeOrUriArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_accept_pair(a.code_or_uri).await)
        }
        "sync_start_oneshot_send" => {
            let a: SyncOneshotSendArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_sync_start_oneshot_send(a.mode, a.include_relay, a.scope)
                    .await,
            )
        }
        "sync_start_receive" => {
            let a: SyncCodeOrUriArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_start_receive(a.code_or_uri).await)
        }
        "sync_apply_preview" => {
            let a: SyncApplyPreviewArgs = parse_args(params)?;
            to_json_value(
                runtime
                    .cmd_sync_apply_preview(a.preview_id, a.import_mode)
                    .await,
            )
        }
        "sync_discard_preview" => {
            let a: SyncPreviewIdArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_discard_preview(a.preview_id).await)
        }
        "sync_get_flow_status" => {
            let a: SyncSessionIdArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_get_flow_status(a.session_id).await)
        }
        "sync_submit_sas" => {
            let a: SyncSubmitSasArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_submit_sas(a.session_id, a.sas_code).await)
        }
        "sync_confirm_sas" => {
            let a: SyncConfirmSasArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_confirm_sas(a.session_id, a.approved).await)
        }
        "sync_cancel_flow" => {
            let a: SyncSessionIdArgs = parse_args(params)?;
            to_json_value(runtime.cmd_sync_cancel_flow(a.session_id).await)
        }
        _ => Err(format!("未知指令: {cmd}")),
    }
}

async fn handle_rpc(
    Path(cmd): Path<String>,
    State(state): State<WebAppState>,
    body: axum::body::Bytes,
) -> Response {
    let params: Value = if body.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice(&body) {
            Ok(v) => v,
            Err(e) => {
                return (
                    StatusCode::BAD_REQUEST,
                    [(
                        header::X_CONTENT_TYPE_OPTIONS,
                        HeaderValue::from_static("nosniff"),
                    )],
                    Json(json!({ "ok": false, "error": format!("JSON 解析失败: {e}") })),
                )
                    .into_response();
            }
        }
    };

    let resp = match dispatch_rpc(&state.runtime, &cmd, params).await {
        Ok(result) => (
            StatusCode::OK,
            [(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            )],
            Json(json!({ "ok": true, "result": result })),
        ),
        Err(err) => (
            StatusCode::OK,
            [(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            )],
            Json(json!({ "ok": false, "error": err })),
        ),
    };
    resp.into_response()
}

async fn handle_sse_events(
    State(state): State<WebAppState>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let rx = state.runtime.subscribe_events();
    let stream = stream::unfold(rx, |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok(ev) => {
                    let data = serde_json::to_string(&ev).unwrap_or_default();
                    let event = Event::default().data(data);
                    return Some((Ok(event), rx));
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    });

    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("keep-alive"),
    )
}

fn content_type_for_path(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("ico") => "image/x-icon",
        Some("json") => "application/json; charset=utf-8",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn resolve_safe_relative(raw_path: &str) -> Option<PathBuf> {
    let decoded = percent_encoding::percent_decode_str(raw_path)
        .decode_utf8()
        .ok()?;
    if decoded.contains('\\') || decoded.contains('\0') {
        return None;
    }
    let trimmed = decoded.trim_start_matches('/');
    if trimmed.is_empty() {
        return Some(PathBuf::from("index.html"));
    }
    let candidate = std::path::Path::new(trimmed);
    let mut clean = PathBuf::new();
    for comp in candidate.components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => continue,
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if clean.as_os_str().is_empty() {
        Some(PathBuf::from("index.html"))
    } else {
        Some(clean)
    }
}

async fn serve_file_response(path: &std::path::Path, is_immutable_asset: bool) -> Response {
    let bytes = match tokio::fs::read(path).await {
        Ok(b) => b,
        Err(_) => return (StatusCode::NOT_FOUND, "Not Found").into_response(),
    };

    let ctype = content_type_for_path(path);
    let cache = if is_immutable_asset {
        "public, max-age=31536000, immutable"
    } else if path.extension().and_then(|e| e.to_str()) == Some("html") {
        "no-cache"
    } else {
        "public, max-age=3600"
    };

    let mut resp = Response::new(Body::from(bytes));
    *resp.status_mut() = StatusCode::OK;
    let headers = resp.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(ctype));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    resp
}

async fn handle_static_fallback(State(state): State<WebAppState>, uri: Uri) -> Response {
    let req_path = uri.path();
    if req_path.starts_with("/api/") || req_path.starts_with("/sub/") {
        return (StatusCode::NOT_FOUND, "Not Found").into_response();
    }

    let Some(rel) = resolve_safe_relative(req_path) else {
        return (StatusCode::BAD_REQUEST, "Invalid Path").into_response();
    };

    let target = state.static_dir.join(&rel);
    if tokio::fs::metadata(&target)
        .await
        .map(|m| m.is_file())
        .unwrap_or(false)
    {
        let is_asset = req_path.starts_with("/assets/");
        return serve_file_response(&target, is_asset).await;
    }

    // SPA fallback only for extensionless navigation routes
    if rel.extension().is_none() {
        let index_path = state.static_dir.join("index.html");
        if tokio::fs::metadata(&index_path)
            .await
            .map(|m| m.is_file())
            .unwrap_or(false)
        {
            return serve_file_response(&index_path, false).await;
        }
    }

    (StatusCode::NOT_FOUND, "Not Found").into_response()
}

pub fn build_web_router(runtime: Arc<AppRuntime>, static_dir: PathBuf) -> Router {
    let sub_router = sub_server::sub_routes(runtime.clone());
    let web_state = WebAppState {
        runtime,
        static_dir,
    };

    Router::new()
        .route("/api/rpc/:cmd", post(handle_rpc))
        .route("/api/events", get(handle_sse_events))
        .with_state(web_state.clone())
        .layer(DefaultBodyLimit::max(32 * 1024 * 1024))
        .merge(sub_router)
        .fallback(get(handle_static_fallback).with_state(web_state))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::StorageManager;
    use tokio::net::TcpListener;
    use uuid::Uuid;

    #[tokio::test]
    async fn test_web_router_health_rpc_sub_and_static_security() {
        let tmp_root =
            std::env::temp_dir().join(format!("configbox_web_test_{}", Uuid::new_v4().simple()));
        let data_dir = tmp_root.join("data");
        let dist_dir = tmp_root.join("dist");
        std::fs::create_dir_all(&dist_dir).unwrap();
        std::fs::write(
            dist_dir.join("index.html"),
            "<!doctype html><html><title>ConfigBox</title><body>ok</body></html>",
        )
        .unwrap();

        let storage = StorageManager::with_root(data_dir, true);
        let runtime = Arc::new(AppRuntime::new_web_server(storage, 17890));
        let app = build_web_router(runtime, dist_dir);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let base = format!("http://{addr}");

        // 1. /healthz
        let hz = client.get(format!("{base}/healthz")).send().await.unwrap();
        assert_eq!(hz.status(), reqwest::StatusCode::OK);
        assert_eq!(hz.text().await.unwrap(), "ok");

        // 2. Static index.html
        let index_resp = client.get(format!("{base}/")).send().await.unwrap();
        assert_eq!(index_resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            index_resp
                .headers()
                .get("x-content-type-options")
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert!(index_resp.text().await.unwrap().contains("ConfigBox"));

        // 3. Path traversal rejection
        let traversal = client
            .get(format!("{base}/..%2Fdata%2Fsettings.json"))
            .send()
            .await
            .unwrap();
        assert_eq!(traversal.status(), reqwest::StatusCode::BAD_REQUEST);

        // 4. RPC get_snapshot starts clean with zero nodes
        let snap_resp: Value = client
            .post(format!("{base}/api/rpc/get_snapshot"))
            .json(&json!({}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(snap_resp["ok"], json!(true));
        assert_eq!(snap_resp["result"]["nodes"].as_array().unwrap().len(), 0);
        assert_eq!(snap_resp["result"]["subServerRunning"], json!(true));

        // 5. RPC import_nodes_raw + GET /sub/active.yaml
        let imp_resp: Value = client
            .post(format!("{base}/api/rpc/import_nodes_raw"))
            .json(&json!({
                "rawText": "trojan://secret@node.example.com:443#TestWebNode",
                "tags": ["测试"]
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(imp_resp["ok"], json!(true));
        assert_eq!(imp_resp["result"]["nodes"].as_array().unwrap().len(), 1);

        let sub_yaml = client
            .get(format!("{base}/sub/active.yaml"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(sub_yaml.contains("TestWebNode"));

        server_handle.abort();
        let _ = std::fs::remove_dir_all(&tmp_root);
    }
}
