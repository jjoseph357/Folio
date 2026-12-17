use crate::AppState;
use axum::{
    Json,
    extract::{
        Multipart, Path, Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::IntoResponse,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, RwLock},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::broadcast;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayingStatus {
    pub score_title: String,
    pub composer: String,
    pub page: usize,
    pub total_pages: usize,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub user_id: String,
    pub display_name: String,
    pub instrument: String,
    pub friend_code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FriendView {
    pub user_id: String,
    pub display_name: String,
    pub instrument: String,
    pub friend_code: String,
    pub online: bool,
    pub currently_playing: Option<PlayingStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedScoreMeta {
    pub id: String,
    pub from_user_id: String,
    pub from_display_name: String,
    pub to_user_id: Option<String>,
    pub title: String,
    pub composer: String,
    pub arranger: String,
    pub artist: String,
    pub tags: Vec<String>,
    pub page_count: usize,
    pub layout_json: serde_json::Value,
    pub annotations_json: serde_json::Value,
    pub jump_markers_json: serde_json::Value,
    pub created_at: u64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedState {
    profiles: HashMap<String, UserProfile>,
    friendships: HashMap<String, HashSet<String>>,
    shares: HashMap<String, SharedScoreMeta>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum WsEvent {
    PresenceUpdated {
        user_id: String,
        online: bool,
        currently_playing: Option<PlayingStatus>,
    },
    ShareReceived {
        to_user_id: Option<String>,
        share: SharedScoreMeta,
    },
    FriendAdded {
        user_id: String,
        friend_id: String,
    },
}

pub struct SocialStore {
    data_dir: PathBuf,
    state: RwLock<PersistedState>,
    online_users: RwLock<HashMap<String, usize>>,
    playing: RwLock<HashMap<String, PlayingStatus>>,
    tx: broadcast::Sender<WsEvent>,
}

impl SocialStore {
    pub fn load(data_dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(data_dir.join("shares"))
            .map_err(|e| format!("create data dir: {e}"))?;
        let state_path = data_dir.join("state.json");
        let state = if state_path.exists() {
            let raw = std::fs::read_to_string(&state_path).unwrap_or_default();
            serde_json::from_str(&raw).unwrap_or_default()
        } else {
            PersistedState::default()
        };

        let (tx, _) = broadcast::channel(128);
        Ok(Self {
            data_dir,
            state: RwLock::new(state),
            online_users: RwLock::new(HashMap::new()),
            playing: RwLock::new(HashMap::new()),
            tx,
        })
    }

    fn save_locked(&self, state: &PersistedState) {
        if let Ok(json) = serde_json::to_string_pretty(state) {
            let _ = std::fs::write(self.data_dir.join("state.json"), json);
        }
    }

    pub fn upsert_profile(
        &self,
        user_id: String,
        display_name: String,
        instrument: String,
    ) -> UserProfile {
        let mut st = self.state.write().unwrap();
        let profile = if let Some(existing) = st.profiles.get_mut(&user_id) {
            existing.display_name = display_name;
            existing.instrument = instrument;
            existing.clone()
        } else {
            let code = generate_friend_code(&user_id);
            let created = UserProfile {
                user_id: user_id.clone(),
                display_name,
                instrument,
                friend_code: code,
            };
            st.profiles.insert(user_id, created.clone());
            created
        };
        self.save_locked(&st);
        profile
    }

    pub fn add_friend_by_code(
        &self,
        user_id: &str,
        friend_code: &str,
    ) -> Result<FriendView, String> {
        let normalized = friend_code.trim().to_uppercase();
        let mut st = self.state.write().unwrap();
        let target = st
            .profiles
            .values()
            .find(|p| p.friend_code.to_uppercase() == normalized)
            .cloned()
            .ok_or_else(|| format!("No musician found with code {normalized}"))?;

        if target.user_id == user_id {
            return Err("You cannot add your own friend code".into());
        }

        st.friendships
            .entry(user_id.to_string())
            .or_default()
            .insert(target.user_id.clone());
        st.friendships
            .entry(target.user_id.clone())
            .or_default()
            .insert(user_id.to_string());
        self.save_locked(&st);

        let _ = self.tx.send(WsEvent::FriendAdded {
            user_id: user_id.to_string(),
            friend_id: target.user_id.clone(),
        });

        let online = self.is_online(&target.user_id);
        let currently_playing = self.playing.read().unwrap().get(&target.user_id).cloned();

        Ok(FriendView {
            user_id: target.user_id,
            display_name: target.display_name,
            instrument: target.instrument,
            friend_code: target.friend_code,
            online,
            currently_playing,
        })
    }

    pub fn list_friends_and_inbox(
        &self,
        user_id: &str,
    ) -> (Vec<FriendView>, Vec<SharedScoreMeta>) {
        let st = self.state.read().unwrap();
        let online_map = self.online_users.read().unwrap();
        let playing_map = self.playing.read().unwrap();

        let friends = st
            .friendships
            .get(user_id)
            .map(|ids| {
                ids.iter()
                    .filter_map(|fid| {
                        let p = st.profiles.get(fid)?;
                        Some(FriendView {
                            user_id: p.user_id.clone(),
                            display_name: p.display_name.clone(),
                            instrument: p.instrument.clone(),
                            friend_code: p.friend_code.clone(),
                            online: online_map.get(fid).copied().unwrap_or(0) > 0,
                            currently_playing: playing_map.get(fid).cloned(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let mut inbox: Vec<SharedScoreMeta> = st
            .shares
            .values()
            .filter(|s| s.to_user_id.as_deref() == Some(user_id))
            .cloned()
            .collect();
        inbox.sort_by(|a, b| b.created_at.cmp(&a.created_at));

        (friends, inbox)
    }

    pub fn set_playing(&self, user_id: String, status: Option<PlayingStatus>) {
        {
            let mut map = self.playing.write().unwrap();
            match &status {
                Some(s) => {
                    map.insert(user_id.clone(), s.clone());
                }
                None => {
                    map.remove(&user_id);
                }
            }
        }
        let online = self.is_online(&user_id);
        let _ = self.tx.send(WsEvent::PresenceUpdated {
            user_id,
            online,
            currently_playing: status,
        });
    }

    pub fn mark_connected(&self, user_id: &str) {
        {
            let mut map = self.online_users.write().unwrap();
            *map.entry(user_id.to_string()).or_insert(0) += 1;
        }
        let currently_playing = self.playing.read().unwrap().get(user_id).cloned();
        let _ = self.tx.send(WsEvent::PresenceUpdated {
            user_id: user_id.to_string(),
            online: true,
            currently_playing,
        });
    }

    pub fn mark_disconnected(&self, user_id: &str) {
        let still_online = {
            let mut map = self.online_users.write().unwrap();
            if let Some(count) = map.get_mut(user_id) {
                *count = count.saturating_sub(1);
                *count > 0
            } else {
                false
            }
        };
        if !still_online {
            self.playing.write().unwrap().remove(user_id);
        }
        let currently_playing = self.playing.read().unwrap().get(user_id).cloned();
        let _ = self.tx.send(WsEvent::PresenceUpdated {
            user_id: user_id.to_string(),
            online: still_online,
            currently_playing,
        });
    }

    fn is_online(&self, user_id: &str) -> bool {
        self.online_users
            .read()
            .unwrap()
            .get(user_id)
            .copied()
            .unwrap_or(0)
            > 0
    }

    pub fn save_share(&self, share: SharedScoreMeta, pdf_bytes: &[u8]) -> Result<(), String> {
        let pdf_path = self.data_dir.join("shares").join(format!("{}.pdf", share.id));
        std::fs::write(&pdf_path, pdf_bytes).map_err(|e| format!("write share pdf: {e}"))?;
        {
            let mut st = self.state.write().unwrap();
            st.shares.insert(share.id.clone(), share.clone());
            self.save_locked(&st);
        }
        let _ = self.tx.send(WsEvent::ShareReceived {
            to_user_id: share.to_user_id.clone(),
            share,
        });
        Ok(())
    }

    pub fn get_share_meta(&self, id: &str) -> Option<SharedScoreMeta> {
        self.state.read().unwrap().shares.get(id).cloned()
    }

    pub fn get_share_pdf(&self, id: &str) -> Option<Vec<u8>> {
        // Basic path-traversal guard: share IDs are UUIDs/alphanumeric
        if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return None;
        }
        std::fs::read(self.data_dir.join("shares").join(format!("{id}.pdf"))).ok()
    }

    pub fn dismiss_share(&self, id: &str, user_id: &str) -> bool {
        if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return false;
        }
        let removed = {
            let mut st = self.state.write().unwrap();
            let allowed = st.shares.get(id).is_some_and(|s| {
                s.to_user_id.as_deref() == Some(user_id) || s.from_user_id == user_id
            });
            if allowed {
                st.shares.remove(id);
                self.save_locked(&st);
                true
            } else {
                false
            }
        };
        if removed {
            let _ = std::fs::remove_file(self.data_dir.join("shares").join(format!("{id}.pdf")));
        }
        removed
    }
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn generate_friend_code(seed: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in seed.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    const ALPHABET: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
    let mut code = String::from("FOLIO-");
    for i in 0..4 {
        let idx = ((hash >> (i * 8)) as usize) % ALPHABET.len();
        code.push(ALPHABET[idx] as char);
    }
    code
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertProfileReq {
    pub user_id: String,
    pub display_name: String,
    pub instrument: String,
}

pub async fn upsert_profile(
    State(state): State<Arc<AppState>>,
    Json(req): Json<UpsertProfileReq>,
) -> impl IntoResponse {
    let profile = state.social.upsert_profile(
        req.user_id,
        if req.display_name.trim().is_empty() {
            "Musician".into()
        } else {
            req.display_name.trim().to_string()
        },
        req.instrument.trim().to_string(),
    );
    (StatusCode::OK, Json(profile))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserIdQuery {
    pub user_id: String,
}

pub async fn list_friends(
    State(state): State<Arc<AppState>>,
    Query(q): Query<UserIdQuery>,
) -> impl IntoResponse {
    let (friends, inbox) = state.social.list_friends_and_inbox(&q.user_id);
    (
        StatusCode::OK,
        Json(serde_json::json!({
            "friends": friends,
            "inbox": inbox,
        })),
    )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddFriendReq {
    pub user_id: String,
    pub friend_code: String,
}

pub async fn add_friend(
    State(state): State<Arc<AppState>>,
    Json(req): Json<AddFriendReq>,
) -> impl IntoResponse {
    match state
        .social
        .add_friend_by_code(&req.user_id, &req.friend_code)
    {
        Ok(friend) => (StatusCode::OK, Json(serde_json::json!({ "friend": friend }))).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceReq {
    pub user_id: String,
    pub currently_playing: Option<PlayingStatus>,
}

pub async fn update_presence(
    State(state): State<Arc<AppState>>,
    Json(req): Json<PresenceReq>,
) -> impl IntoResponse {
    state.social.set_playing(req.user_id, req.currently_playing);
    StatusCode::NO_CONTENT
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShareMetaPayload {
    from_user_id: String,
    from_display_name: String,
    to_user_id: Option<String>,
    title: String,
    composer: String,
    #[serde(default)]
    arranger: String,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    tags: Vec<String>,
    page_count: usize,
    layout_json: serde_json::Value,
    annotations_json: serde_json::Value,
    jump_markers_json: serde_json::Value,
}

pub async fn create_share(
    State(state): State<Arc<AppState>>,
    mut multipart: Multipart,
) -> impl IntoResponse {
    let mut meta_raw: Option<String> = None;
    let mut pdf_bytes: Option<Vec<u8>> = None;

    while let Ok(Some(field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        if name == "meta" {
            if let Ok(text) = field.text().await {
                meta_raw = Some(text);
            }
        } else if name == "pdf" {
            if let Ok(bytes) = field.bytes().await {
                pdf_bytes = Some(bytes.to_vec());
            }
        }
    }

    let Some(meta_str) = meta_raw else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Missing metadata field" })),
        )
            .into_response();
    };
    let Some(pdf) = pdf_bytes else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Missing PDF payload" })),
        )
            .into_response();
    };

    let payload: ShareMetaPayload = match serde_json::from_str(&meta_str) {
        Ok(p) => p,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("Invalid share metadata: {e}") })),
            )
                .into_response();
        }
    };

    let id = uuid::Uuid::new_v4().to_string();
    let share = SharedScoreMeta {
        id: id.clone(),
        from_user_id: payload.from_user_id,
        from_display_name: payload.from_display_name,
        to_user_id: payload.to_user_id,
        title: payload.title,
        composer: payload.composer,
        arranger: payload.arranger,
        artist: payload.artist,
        tags: payload.tags,
        page_count: payload.page_count,
        layout_json: payload.layout_json,
        annotations_json: payload.annotations_json,
        jump_markers_json: payload.jump_markers_json,
        created_at: now_millis(),
    };

    if let Err(e) = state.social.save_share(share.clone(), &pdf) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response();
    }

    (StatusCode::CREATED, Json(serde_json::json!({ "share": share }))).into_response()
}

pub async fn get_share_meta(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match state.social.get_share_meta(&id) {
        Some(share) => (StatusCode::OK, Json(serde_json::json!({ "share": share }))).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Share not found" })),
        )
            .into_response(),
    }
}

pub async fn dismiss_share(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<UserIdQuery>,
) -> impl IntoResponse {
    if state.social.dismiss_share(&id, &q.user_id) {
        (StatusCode::OK, Json(serde_json::json!({ "ok": true }))).into_response()
    } else {
        (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Share not found or not authorized" })),
        )
            .into_response()
    }
}

pub async fn get_share_pdf(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> impl IntoResponse {
    match state.social.get_share_pdf(&id) {
        Some(bytes) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/pdf"),
            );
            (StatusCode::OK, headers, bytes).into_response()
        }
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Shared PDF not found" })),
        )
            .into_response(),
    }
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    Query(q): Query<UserIdQuery>,
    State(state): State<Arc<AppState>>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, q.user_id, state))
}

async fn handle_socket(socket: WebSocket, user_id: String, state: Arc<AppState>) {
    state.social.mark_connected(&user_id);
    let mut rx = state.social.tx.subscribe();
    let (mut sender, mut receiver) = socket.split();

    let send_task = tokio::spawn(async move {
        while let Ok(evt) = rx.recv().await {
            if let Ok(text) = serde_json::to_string(&evt) {
                if sender.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
        }
    });

    while let Some(Ok(msg)) = receiver.next().await {
        if let Message::Close(_) = msg {
            break;
        }
    }

    send_task.abort();
    state.social.mark_disconnected(&user_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn friend_code_and_mutual_friendship_work() {
        let dir = std::env::temp_dir().join(format!("folio-test-{}", uuid::Uuid::new_v4()));
        let store = SocialStore::load(dir.clone()).unwrap();
        let p1 = store.upsert_profile("u1".into(), "Alice".into(), "Piano".into());
        let p2 = store.upsert_profile("u2".into(), "Bob".into(), "Violin".into());
        assert!(p1.friend_code.starts_with("FOLIO-"));

        let added = store.add_friend_by_code("u1", &p2.friend_code).unwrap();
        assert_eq!(added.display_name, "Bob");

        store.set_playing(
            "u2".into(),
            Some(PlayingStatus {
                score_title: "Ballade No. 1".into(),
                composer: "Chopin".into(),
                page: 3,
                total_pages: 12,
                updated_at: 100,
            }),
        );

        let (friends, _) = store.list_friends_and_inbox("u1");
        assert_eq!(friends.len(), 1);
        assert_eq!(
            friends[0].currently_playing.as_ref().unwrap().score_title,
            "Ballade No. 1"
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}
