//! IMSLP endpoints for local development.
//!
//! Search, work detail and stats are implemented once, in the Cloudflare Worker
//! (`worker/src/imslp.ts`): IMSLP's HTML and wikitext parsing is intricate and two
//! copies drift apart. In local dev this server forwards those routes to the worker
//! (`FOLIO_IMSLP_UPSTREAM`, default the production worker; point it at
//! `http://127.0.0.1:8787` while running `wrangler dev`).

use crate::AppState;
use axum::{
    Json,
    extract::{Query, RawQuery, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::IntoResponse,
};
use serde::Deserialize;
use std::sync::Arc;

const DEFAULT_UPSTREAM: &str = "https://folio-api.jjoseph357.workers.dev";

#[derive(Debug, Deserialize)]
pub struct DownloadQuery {
    pub file: String,
}

fn upstream_base() -> String {
    std::env::var("FOLIO_IMSLP_UPSTREAM")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_UPSTREAM.to_string())
}

/// `<base>/api/imslp/<route>?<query>`, passing the query string through untouched.
pub fn upstream_url(base: &str, route: &str, query: Option<&str>) -> String {
    let mut url = format!("{}/api/imslp/{}", base.trim_end_matches('/'), route);
    if let Some(q) = query.filter(|q| !q.is_empty()) {
        url.push('?');
        url.push_str(q);
    }
    url
}

async fn forward(state: &AppState, route: &str, query: Option<String>) -> axum::response::Response {
    let url = upstream_url(&upstream_base(), route, query.as_deref());
    match state.http.get(&url).send().await {
        Ok(resp) => {
            let status =
                StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
            let content_type = resp
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| HeaderValue::from_bytes(v.as_bytes()).ok())
                .unwrap_or_else(|| HeaderValue::from_static("application/json"));
            match resp.bytes().await {
                Ok(body) => {
                    let mut headers = HeaderMap::new();
                    headers.insert(header::CONTENT_TYPE, content_type);
                    (status, headers, body).into_response()
                }
                Err(err) => bad_gateway(format!("IMSLP upstream read failed: {err}")),
            }
        }
        Err(err) => bad_gateway(format!("IMSLP upstream {url} unreachable: {err}")),
    }
}

fn bad_gateway(message: String) -> axum::response::Response {
    (StatusCode::BAD_GATEWAY, Json(serde_json::json!({ "error": message }))).into_response()
}

pub async fn search_imslp(State(state): State<Arc<AppState>>, RawQuery(q): RawQuery) -> impl IntoResponse {
    forward(&state, "search", q).await
}

pub async fn get_imslp_work_files(
    State(state): State<Arc<AppState>>,
    RawQuery(q): RawQuery,
) -> impl IntoResponse {
    forward(&state, "work", q).await
}

pub async fn get_imslp_image(State(state): State<Arc<AppState>>, RawQuery(q): RawQuery) -> impl IntoResponse {
    forward(&state, "image", q).await
}

/// The IMSLP work a downloaded file belongs to, from its file name.
pub async fn get_imslp_file_work(
    State(state): State<Arc<AppState>>,
    RawQuery(q): RawQuery,
) -> impl IntoResponse {
    forward(&state, "file", q).await
}

pub async fn get_imslp_stats(State(state): State<Arc<AppState>>, RawQuery(q): RawQuery) -> impl IntoResponse {
    forward(&state, "stats", q).await
}

pub async fn download_imslp_pdf(
    State(state): State<Arc<AppState>>,
    Query(params): Query<DownloadQuery>,
) -> impl IntoResponse {
    let file = params.file.trim();
    if file.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Missing file parameter" })),
        )
            .into_response();
    }

    // Resolve canonical URL via MediaWiki imageinfo first
    let info_url = format!(
        "https://imslp.org/api.php?action=query&titles=File:{}&prop=imageinfo&iiprop=url&format=json",
        urlencoding::encode(file)
    );

    let mut candidate_urls = Vec::new();
    if let Ok(resp) = state.http.get(&info_url).send().await {
        if let Ok(json) = resp.json::<serde_json::Value>().await {
            if let Some(pages) = json["query"]["pages"].as_object() {
                for (_, page) in pages {
                    if let Some(u) = page["imageinfo"]
                        .as_array()
                        .and_then(|a| a.first())
                        .and_then(|x| x["url"].as_str())
                    {
                        candidate_urls.push(u.to_string());
                    }
                }
            }
        }
    }
    candidate_urls.push(format!(
        "https://imslp.org/wiki/Special:IMSLPImageHandler/{}",
        urlencoding::encode(file)
    ));

    // Set IMSLP disclaimer acceptance cookie header so direct PDF mirror serves the binary
    for url in candidate_urls {
        let resp = state
            .http
            .get(&url)
            .header(header::COOKIE, "imslpdisclaimeraccepted=yes")
            .send()
            .await;

        if let Ok(r) = resp {
            if r.status().is_success() {
                if let Ok(bytes) = r.bytes().await {
                    if bytes.len() > 8 && &bytes[..4] == b"%PDF" {
                        let mut headers = HeaderMap::new();
                        headers.insert(
                            header::CONTENT_TYPE,
                            HeaderValue::from_static("application/pdf"),
                        );
                        return (StatusCode::OK, headers, bytes).into_response();
                    }
                }
            }
        }
    }

    (
        StatusCode::BAD_GATEWAY,
        Json(serde_json::json!({
            "error": "Could not directly fetch PDF from IMSLP (file may require manual browser download on imslp.org)."
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_upstream_urls() {
        assert_eq!(
            upstream_url("http://127.0.0.1:8787/", "search", Some("q=chopin&by=composer")),
            "http://127.0.0.1:8787/api/imslp/search?q=chopin&by=composer"
        );
        assert_eq!(
            upstream_url(DEFAULT_UPSTREAM, "stats", None),
            "https://folio-api.jjoseph357.workers.dev/api/imslp/stats"
        );
        assert_eq!(upstream_url("http://x", "work", Some("")), "http://x/api/imslp/work");
    }
}
