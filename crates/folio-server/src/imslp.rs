use crate::AppState;
use axum::{
    Json,
    extract::{Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::IntoResponse,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Debug, Deserialize)]
pub struct SearchQuery {
    pub q: String,
}

#[derive(Debug, Deserialize)]
pub struct WorkQuery {
    pub title: String,
}

#[derive(Debug, Deserialize)]
pub struct DownloadQuery {
    pub file: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImslpSearchItem {
    pub page_title: String,
    pub work_title: String,
    pub composer: String,
    pub snippet: String,
    pub page_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImslpFileItem {
    pub imslp_id: Option<String>,
    pub file_name: String,
    pub display_name: String,
    pub size_label: Option<String>,
    pub pages_label: Option<String>,
    pub downloads: u64,
    /// Rating out of 5.0 when available from IMSLP.
    pub rating: Option<f32>,
    pub rating_count: u32,
    pub direct_url: String,
}

/// Splits an IMSLP page title like "Nocturnes, Op.9 (Chopin, Frédéric)" into (work, composer).
pub fn parse_imslp_title(page_title: &str) -> (String, String) {
    if let Some(open_idx) = page_title.rfind('(') {
        if page_title.ends_with(')') && open_idx > 0 {
            let work = page_title[..open_idx].trim().to_string();
            let raw_composer = page_title[open_idx + 1..page_title.len() - 1].trim();
            // Convert "Chopin, Frédéric" -> "Frédéric Chopin"
            let composer = if let Some((last, first)) = raw_composer.split_once(',') {
                format!("{} {}", first.trim(), last.trim())
            } else {
                raw_composer.to_string()
            };
            return (work, composer);
        }
    }
    (page_title.trim().to_string(), String::new())
}

fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&quot;", "\"")
        .replace("&amp;", "&")
        .replace("&#039;", "'")
}

async fn query_imslp_search(http: &reqwest::Client, term: &str) -> Result<Vec<ImslpSearchItem>, String> {
    let url = format!(
        "https://imslp.org/api.php?action=query&list=search&srsearch={}&srnamespace=0&srlimit=18&format=json",
        urlencoding::encode(term)
    );
    let resp = http
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("IMSLP request failed: {e}"))?;
    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid IMSLP response: {e}"))?;

    Ok(body["query"]["search"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|entry| {
                    let page_title = entry["title"].as_str()?.to_string();
                    let (work_title, composer) = parse_imslp_title(&page_title);
                    let snippet = strip_html_tags(entry["snippet"].as_str().unwrap_or(""));
                    let page_url = format!(
                        "https://imslp.org/wiki/{}",
                        urlencoding::encode(&page_title.replace(' ', "_"))
                    );
                    Some(ImslpSearchItem {
                        page_title,
                        work_title,
                        composer,
                        snippet,
                        page_url,
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

async fn query_imslp_opensearch(http: &reqwest::Client, term: &str) -> Vec<ImslpSearchItem> {
    let url = format!(
        "https://imslp.org/api.php?action=opensearch&search={}&limit=12&format=json",
        urlencoding::encode(term)
    );
    let Ok(resp) = http.get(&url).send().await else {
        return Vec::new();
    };
    let Ok(body) = resp.json::<serde_json::Value>().await else {
        return Vec::new();
    };
    body.get(1)
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|t| {
                    let page_title = t.as_str()?.to_string();
                    let (work_title, composer) = parse_imslp_title(&page_title);
                    let page_url = format!(
                        "https://imslp.org/wiki/{}",
                        urlencoding::encode(&page_title.replace(' ', "_"))
                    );
                    Some(ImslpSearchItem {
                        page_title,
                        work_title,
                        composer,
                        snippet: String::new(),
                        page_url,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Builds progressively looser fallback queries so searches like "Chopin Nocturne Op. 9"
/// cleanly match IMSLP's "Nocturnes, Op.9 (Chopin, Frédéric)".
fn build_search_candidates(raw: &str) -> Vec<String> {
    let mut candidates = vec![raw.to_string()];

    // Normalize "Op. 9" -> "Op.9" and strip stray punctuation
    let compact_op = raw
        .replace("Op. ", "Op.")
        .replace("op. ", "Op.")
        .replace("No. ", "No.")
        .replace("no. ", "No.");
    if compact_op != raw {
        candidates.push(compact_op.clone());
    }

    // Remove short opus/number tokens and keep main musical keywords
    let words: Vec<&str> = raw
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 3 && !w.eq_ignore_ascii_case("op") && !w.eq_ignore_ascii_case("no"))
        .collect();
    if words.len() >= 2 {
        let joined = words.join(" ");
        if !candidates.contains(&joined) {
            candidates.push(joined);
        }
        // Prefix-match fallback (e.g. "Nocturne*" matches "Nocturnes")
        let wildcard = words
            .iter()
            .map(|w| format!("{w}*"))
            .collect::<Vec<_>>()
            .join(" ");
        if !candidates.contains(&wildcard) {
            candidates.push(wildcard);
        }
    }
    if let Some(longest) = words.iter().max_by_key(|w| w.len()) {
        let s = (*longest).to_string();
        if !candidates.contains(&s) {
            candidates.push(s);
        }
    }

    candidates
}

pub async fn search_imslp(
    State(state): State<Arc<AppState>>,
    Query(params): Query<SearchQuery>,
) -> impl IntoResponse {
    let q = params.q.trim();
    if q.is_empty() {
        return (StatusCode::OK, Json(serde_json::json!({ "results": [] }))).into_response();
    }

    let mut last_err: Option<String> = None;
    for candidate in build_search_candidates(q) {
        match query_imslp_search(&state.http, &candidate).await {
            Ok(items) if !items.is_empty() => {
                return (StatusCode::OK, Json(serde_json::json!({ "results": items }))).into_response();
            }
            Ok(_) => {}
            Err(e) => last_err = Some(e),
        }
    }

    // Final fallback: MediaWiki opensearch title prefix lookup
    let open = query_imslp_opensearch(&state.http, q).await;
    if !open.is_empty() {
        return (StatusCode::OK, Json(serde_json::json!({ "results": open }))).into_response();
    }

    if let Some(err) = last_err {
        return (
            StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response();
    }

    (StatusCode::OK, Json(serde_json::json!({ "results": [] }))).into_response()
}

pub async fn get_imslp_work_files(
    State(state): State<Arc<AppState>>,
    Query(params): Query<WorkQuery>,
) -> impl IntoResponse {
    let title = params.title.trim();
    if title.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Missing work title" })),
        )
            .into_response();
    }

    // Fetch rendered MediaWiki HTML (includes download counts, ratings, page counts, sizes, and index links)
    let parse_url = format!(
        "https://imslp.org/api.php?action=parse&page={}&prop=text|wikitext&format=json",
        urlencoding::encode(title)
    );

    let resp = match state.http.get(&parse_url).send().await {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("IMSLP work fetch failed: {e}") })),
            )
                .into_response();
        }
    };

    let body: serde_json::Value = match resp.json().await {
        Ok(v) => v,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("Invalid IMSLP work JSON: {e}") })),
            )
                .into_response();
        }
    };

    let html = body["parse"]["text"]["*"].as_str().unwrap_or("");
    let mut out = extract_imslp_pdfs_from_html(html);

    // Fallback to wikitext if HTML parsing yielded no PDFs
    if out.is_empty() {
        let wikitext = body["parse"]["wikitext"]["*"].as_str().unwrap_or("");
        for (file_name, display_name) in extract_imslp_pdfs_from_wikitext(wikitext) {
            let direct_url = format!(
                "https://imslp.org/wiki/Special:IMSLPImageHandler/{}",
                urlencoding::encode(&file_name)
            );
            out.push(ImslpFileItem {
                imslp_id: None,
                file_name,
                display_name,
                size_label: None,
                pages_label: None,
                downloads: 0,
                rating: None,
                rating_count: 0,
                direct_url,
            });
        }
    }

    sort_imslp_editions_by_best(&mut out);
    out.truncate(35);

    (StatusCode::OK, Json(serde_json::json!({ "files": out }))).into_response()
}

/// Computes a balanced "Best Edition" ranking combining user rating (when present) and download volume.
pub fn edition_quality_score(item: &ImslpFileItem) -> f64 {
    let pop = ((item.downloads + 1) as f64).log10(); // 100k downloads -> 5.0
    if let Some(r) = item.rating {
        if item.rating_count > 0 {
            // Bayesian-smoothed 5-star rating + popularity tie-breaker
            let v = item.rating_count as f64;
            let prior_mean = 3.8;
            let prior_weight = 5.0;
            let smoothed = (v * (r as f64) + prior_weight * prior_mean) / (v + prior_weight);
            return smoothed * 2.0 + pop;
        }
    }
    pop
}

pub fn sort_imslp_editions_by_best(items: &mut [ImslpFileItem]) {
    items.sort_by(|a, b| {
        edition_quality_score(b)
            .partial_cmp(&edition_quality_score(a))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.downloads.cmp(&a.downloads))
    });
}

fn extract_between<'a>(haystack: &'a str, start_pat: &str, end_pat: &str) -> Option<&'a str> {
    let s = haystack.find(start_pat)? + start_pat.len();
    let rest = &haystack[s..];
    let e = rest.find(end_pat)?;
    Some(&rest[..e])
}

/// Parses rendered IMSLP `we_file_download` HTML blocks for PDF editions, including exact
/// download counts, star ratings, vote counts, file sizes, page counts, and canonical index links.
pub fn extract_imslp_pdfs_from_html(html: &str) -> Vec<ImslpFileItem> {
    let mut results = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for chunk in html.split("id=\"IMSLP").skip(1) {
        let Some(quote_idx) = chunk.find('"') else {
            continue;
        };
        let imslp_id = chunk[..quote_idx].trim();
        if imslp_id.is_empty() || !imslp_id.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }

        // Scope to this edition block (up to next we_file_info or reasonable window)
        let block_end = chunk
            .find("<div class=\"we_file_info")
            .unwrap_or_else(|| chunk.len().min(3200));
        let block = &chunk[..block_end];

        // Extract linked File:...pdf
        let Some(raw_file) = extract_between(block, "href=\"/wiki/File:", "\"") else {
            continue;
        };
        if !raw_file.to_lowercase().ends_with(".pdf") {
            continue;
        }
        let file_name = urlencoding::decode(raw_file)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| raw_file.to_string());
        if !seen.insert(file_name.to_lowercase()) {
            continue;
        }

        // Extract human display label from the download link span
        let display_name = extract_between(
            block,
            "<span class=\"we_file_dlarrow\">&#160;</span></span>",
            "</span></a>",
        )
        .map(strip_html_tags)
        .map(|s| s.replace("&#160;", " ").trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| file_name.replace('_', " "));

        // Extract size & page count right after `#<id></a> - `
        let mut size_label = None;
        let mut pages_label = None;
        if let Some(after_id) = extract_between(block, &format!("#{imslp_id}</a> - "), "<span") {
            let cleaned = strip_html_tags(after_id).trim().to_string();
            for part in cleaned.split(',') {
                let p = part.trim();
                if p.ends_with("MB") || p.ends_with("KB") || p.ends_with("GB") {
                    size_label = Some(p.to_string());
                } else if p.contains("pp.") || p.ends_with(" p.") {
                    pages_label = Some(p.to_string());
                }
            }
        }

        // Extract exact download count from `Total number of downloads: N`
        let downloads = extract_between(block, "Total number of downloads: ", "\"")
            .and_then(|s| s.trim().replace(',', "").parse::<u64>().ok())
            .unwrap_or(0);

        // Extract star rating (IMSLP stores /10 -> divide by 2 for 5-star display) & vote count
        let rating_count = extract_between(
            block,
            &format!("id='num-of-ratings-{imslp_id}'>"),
            "</span>",
        )
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(0);

        let rating = if rating_count > 0 {
            extract_between(
                block,
                &format!("id='current-rating-{imslp_id}'"),
                "</span>",
            )
            .and_then(|s| s.split('>').nth(1))
            .and_then(|txt| txt.split('/').next())
            .and_then(|num| num.trim().parse::<f32>().ok())
            .map(|r10| ((r10 / 2.0) * 10.0).round() / 10.0)
        } else {
            None
        };

        let direct_url = format!("https://imslp.org/wiki/Special:ImagefromIndex/{imslp_id}");

        results.push(ImslpFileItem {
            imslp_id: Some(imslp_id.to_string()),
            file_name,
            display_name,
            size_label,
            pages_label,
            downloads,
            rating,
            rating_count,
            direct_url,
        });
    }

    results
}

/// Extracts `(filename.pdf, description)` pairs from IMSLP `{{#fte:imslpfile ...}}` blocks,
/// supporting multiple numbered files per block (`File Name 1`, `File Name 2`, ...) and nested `{{...}}` templates.
pub fn extract_imslp_pdfs_from_wikitext(wikitext: &str) -> Vec<(String, String)> {
    let mut results = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for block in wikitext.split("{{#fte:imslpfile").skip(1) {
        let mut names = std::collections::BTreeMap::<String, String>::new();
        let mut descs = std::collections::BTreeMap::<String, String>::new();

        for line in block.lines() {
            let trimmed = line.trim();
            if trimmed == "}}" {
                break;
            }
            let stripped = trimmed.trim_start_matches('|').trim();
            if let Some((k, v)) = stripped.split_once('=') {
                let key = k.trim().to_lowercase();
                let val = v.trim();
                if let Some(slot) = key.strip_prefix("file name") {
                    if val.to_lowercase().ends_with(".pdf") {
                        names.insert(slot.trim().to_string(), val.replace(' ', "_"));
                    }
                } else if let Some(slot) = key.strip_prefix("file description") {
                    if !val.is_empty() {
                        descs.insert(slot.trim().to_string(), val.to_string());
                    }
                }
            }
        }

        for (slot, fname) in names {
            if seen.insert(fname.to_lowercase()) {
                let label = descs
                    .get(&slot)
                    .cloned()
                    .unwrap_or_else(|| fname.replace('_', " "));
                results.push((fname, label));
            }
        }
    }

    results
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
    fn parses_imslp_title_and_composer() {
        let (work, comp) = parse_imslp_title("Nocturnes, Op.9 (Chopin, Frédéric)");
        assert_eq!(work, "Nocturnes, Op.9");
        assert_eq!(comp, "Frédéric Chopin");
    }

    #[test]
    fn extracts_pdf_entries_from_imslp_wikitext() {
        let sample = r#"
{{#fte:imslpfile
|File Name 1=PMLP02306-Chopin_Op09_No2.pdf
|File Description 1=Complete Score (Mikuli edition)
}}
"#;
        let files = extract_imslp_pdfs_from_wikitext(sample);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].0, "PMLP02306-Chopin_Op09_No2.pdf");
        assert_eq!(files[0].1, "Complete Score (Mikuli edition)");
    }

    #[test]
    fn extracts_html_editions_with_ratings_and_sorts_best_first() {
        let html = r#"
<div id="IMSLP100" class="we_file_first">
<p><b><a href="https://imslp.org/wiki/Special:ImagefromIndex/100"><span title="Download"><span class="we_file_dlarrwrap"><span class="we_file_dlarrow">&#160;</span></span>Low Scan</span></a></b>
<a href="/wiki/File:Low_Scan.pdf">#100</a> - 1.1MB, 8 pp. <span class="mobilehide625"><span class='current-rating' id='current-rating-100' style='width:50%;'>5.0/10</span> (<span id='num-of-ratings-100'>10</span>)</span><span title="Total number of downloads: 400">400</span>
<div class="we_file_info"></div>
<div id="IMSLP200" class="we_file_first">
<p><b><a href="https://imslp.org/wiki/Special:ImagefromIndex/200"><span title="Download"><span class="we_file_dlarrwrap"><span class="we_file_dlarrow">&#160;</span></span>Complete Urtext</span></a></b>
<a href="/wiki/File:Urtext.pdf">#200</a> - 4.2MB, 16 pp. <span class="mobilehide625"><span class='current-rating' id='current-rating-200' style='width:94%;'>9.4/10</span> (<span id='num-of-ratings-200'>42</span>)</span><span title="Total number of downloads: 142294">142294</span>
<div class="we_file_info"></div>
"#;
        let mut items = extract_imslp_pdfs_from_html(html);
        assert_eq!(items.len(), 2);
        sort_imslp_editions_by_best(&mut items);
        assert_eq!(items[0].file_name, "Urtext.pdf");
        assert_eq!(items[0].downloads, 142294);
        assert_eq!(items[0].rating, Some(4.7));
        assert_eq!(items[0].rating_count, 42);
        assert_eq!(items[0].pages_label.as_deref(), Some("16 pp."));
    }
}
