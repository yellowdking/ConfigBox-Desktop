use configbox_desktop_lib::speedtest;
use configbox_desktop_lib::storage::StorageManager;
use configbox_desktop_lib::web_server::build_web_router;
use configbox_desktop_lib::AppRuntime;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

fn resolve_port() -> u16 {
    std::env::var("CONFIGBOX_PORT")
        .ok()
        .and_then(|v| v.trim().parse::<u16>().ok())
        .filter(|&p| p > 0)
        .unwrap_or(17890)
}

fn run_healthcheck() -> i32 {
    let port = resolve_port();
    let addr: SocketAddr = format!("127.0.0.1:{port}")
        .parse()
        .expect("valid loopback address");
    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_secs(3)) {
        Ok(s) => s,
        Err(_) => return 1,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));

    let req = format!(
        "GET /healthz HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return 1;
    }
    let mut buf = Vec::with_capacity(512);
    if stream.read_to_end(&mut buf).is_err() {
        return 1;
    }
    let text = String::from_utf8_lossy(&buf);
    if (text.starts_with("HTTP/1.1 200") || text.starts_with("HTTP/1.0 200"))
        && text.contains("\r\n\r\nok")
    {
        0
    } else {
        1
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };

    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        } else {
            std::future::pending::<()>().await;
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

#[tokio::main]
async fn main() {
    if std::env::args().any(|a| a == "--healthcheck") {
        std::process::exit(run_healthcheck());
    }

    let host = std::env::var("CONFIGBOX_HOST")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "0.0.0.0".to_string());
    let port = resolve_port();
    let static_dir = std::env::var_os("CONFIGBOX_STATIC_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("./dist"));

    let storage = StorageManager::new();
    let data_dir = storage.data_dir_string();
    let runtime = Arc::new(AppRuntime::new_web_server(storage, port));

    let rt_cleanup = runtime.clone();
    tokio::spawn(async move {
        let root = rt_cleanup.data_dir_path();
        let _ = tokio::task::spawn_blocking(move || {
            speedtest::cleanup_stale_helpers(&root);
        })
        .await;
    });

    let bind_addr = format!("{host}:{port}");
    let listener = tokio::net::TcpListener::bind(&bind_addr)
        .await
        .unwrap_or_else(|e| panic!("failed to bind {bind_addr}: {e}"));

    println!("ConfigBox Web listening on http://{bind_addr} (data: {data_dir})");

    let router = build_web_router(runtime.clone(), static_dir);
    if let Err(e) = axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal())
        .await
    {
        eprintln!("ConfigBox Web server error: {e}");
    }

    runtime.shutdown();
}
