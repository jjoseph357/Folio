mod imslp;
mod social;

use axum::{
    Router,
    extract::DefaultBodyLimit,
    http::Method,
    routing::{get, post},
};
use std::{net::SocketAddr, path::PathBuf, sync::Arc};
use tower_http::cors::{Any, CorsLayer};

pub struct AppState {
    pub social: social::SocialStore,
    pub http: reqwest::Client,
}

#[tokio::main]
async fn main() {
    let data_dir = std::env::var("FOLIO_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(".folio-data"));

    let social = social::SocialStore::load(data_dir).expect("failed to initialize social store");
    let http = reqwest::Client::builder()
        .cookie_store(true)
        .user_agent("FolioSheetMusic/0.2 (https://github.com/folio-sheet-music)")
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .expect("failed to build HTTP client");

    let state = Arc::new(AppState { social, http });

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers(Any);

    let app = Router::new()
        .route("/api/health", get(|| async { axum::Json(serde_json::json!({ "ok": true, "service": "folio-server" })) }))
        // IMSLP endpoints
        .route("/api/imslp/search", get(imslp::search_imslp))
        .route("/api/imslp/work", get(imslp::get_imslp_work_files))
        .route("/api/imslp/stats", get(imslp::get_imslp_stats))
        .route("/api/imslp/image", get(imslp::get_imslp_image))
        .route("/api/imslp/file", get(imslp::get_imslp_file_work))
        .route("/api/imslp/download", get(imslp::download_imslp_pdf))
        // Social, Friends, Live Presence & Score Sharing endpoints
        .route("/api/profile", post(social::upsert_profile))
        .route("/api/friends", get(social::list_friends))
        .route("/api/friends/add", post(social::add_friend))
        .route("/api/presence", post(social::update_presence))
        .route("/api/shares", post(social::create_share))
        .route("/api/shares/{id}", get(social::get_share_meta).delete(social::dismiss_share))
        .route("/api/shares/{id}/pdf", get(social::get_share_pdf))
        .route("/ws", get(social::ws_handler))
        // Allow up to 64 MB PDF uploads for score sharing
        .layer(DefaultBodyLimit::max(64 * 1024 * 1024))
        .layer(cors)
        .with_state(state);

    let port: u16 = std::env::var("FOLIO_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(3001);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    println!("Folio Rust server listening on http://{addr}");

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind folio-server port");
    axum::serve(listener, app)
        .await
        .expect("folio-server exited with error");
}
