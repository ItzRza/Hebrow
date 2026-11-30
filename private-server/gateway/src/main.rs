//! Hebrow Gateway — the only server-side component that talks to PocketBase.
//!
//! # Security model
//!
//! * The client holds **no server secrets**. It authenticates directly with
//!   PocketBase (email/password), then exchanges the resulting PocketBase user
//!   token for a **short-lived** HS256 gateway token at `POST /api/authorize`.
//! * The gateway validates PocketBase tokens by calling PocketBase's
//!   `/api/collections/{users}/auth-refresh` endpoint. It never trusts a token
//!   just because it decodes.
//! * Every PocketBase admin call uses server-side superuser credentials and is
//!   always scoped to the `sub` claim of the verified gateway JWT. Clients
//!   cannot read or write another user's rows.
//! * Sync payloads are opaque `EncryptedBlob` values:
//!   `{ "version": 1, "salt": "<16B b64>", "nonce": "<12B b64>",
//!      "ciphertext": "<b64 ciphertext + GCM tag>" }`.
//!   The gateway validates the envelope shape and size but **never decrypts**.
//!
//! # Endpoints
//!
//! | Method | Path                         | Auth              | Purpose                          |
//! |--------|------------------------------|-------------------|----------------------------------|
//! | GET    | `/healthz`                   | none              | liveness                         |
//! | GET    | `/readyz`                    | none              | readiness (PocketBase ping)      |
//! | POST   | `/api/authorize`             | PocketBase bearer | exchange for a short-lived token |
//! | GET    | `/api/sync`                  | gateway bearer    | list the caller's blobs          |
//! | PUT    | `/api/sync`                  | gateway bearer    | upsert a blob                    |
//! | GET    | `/api/sync/{device_id}`      | gateway bearer    | read a device's blobs            |
//! | DELETE | `/api/sync/{device_id}`      | gateway bearer    | delete a device's blobs          |
//! | GET    | `/api/devices`               | gateway bearer    | list devices                     |
//! | POST   | `/api/devices`               | gateway bearer    | register / touch a device        |
//! | DELETE | `/api/devices/{device_id}`   | gateway bearer    | forget a device and its blobs    |

use std::{
    env,
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use anyhow::Context;
use axum::{
    extract::{DefaultBodyLimit, Extension, Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use jsonwebtoken::{decode, encode, Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use tokio::{net::TcpListener, sync::Mutex};
use tower_http::{
    cors::{Any, CorsLayer},
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};
use uuid::Uuid;

const ISSUER: &str = "hebrow-gateway";
const AUDIENCE: &str = "hebrow-app";
const BLOB_VERSION: u64 = 1;

/// Origins used by Tauri v2 webviews (Windows/Linux/Android) and the Vite dev server.
const DEFAULT_ORIGINS: &[&str] = &[
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
    "http://localhost:1420",
];

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct Config {
    bind_addr: SocketAddr,
    pb_url: String,
    pb_admin_email: String,
    pb_admin_password: String,
    pb_users_collection: String,
    pb_sync_collection: String,
    pb_devices_collection: String,
    jwt_secret: String,
    token_ttl_secs: u64,
    max_blob_bytes: usize,
    allowed_origins: Vec<String>,
}

impl Config {
    fn from_env() -> anyhow::Result<Self> {
        let pb_url = required("POCKETBASE_URL")?
            .trim_end_matches('/')
            .to_string();
        if !(pb_url.starts_with("http://") || pb_url.starts_with("https://")) {
            anyhow::bail!("POCKETBASE_URL must start with http:// or https://");
        }

        // Koyeb/Fly/Render inject PORT. BIND_ADDR is an explicit override for
        // bare-metal/Docker Compose deployments.
        let port = env::var("PORT")
            .ok()
            .and_then(|value| value.parse::<u16>().ok())
            .unwrap_or(8080);
        let raw_bind_addr = env::var("BIND_ADDR").unwrap_or_else(|_| format!("0.0.0.0:{port}"));
        let bind_addr = raw_bind_addr
            .parse::<SocketAddr>()
            .with_context(|| format!("invalid BIND_ADDR: {raw_bind_addr}"))?;

        let pb_users_collection =
            env::var("PB_USERS_COLLECTION").unwrap_or_else(|_| "users".to_string());
        let pb_sync_collection =
            env::var("PB_SYNC_COLLECTION").unwrap_or_else(|_| "sync_blobs".to_string());
        let pb_devices_collection =
            env::var("PB_DEVICES_COLLECTION").unwrap_or_else(|_| "devices".to_string());
        for collection in [
            &pb_users_collection,
            &pb_sync_collection,
            &pb_devices_collection,
        ] {
            validate_collection_name(collection)?;
        }

        let jwt_secret = required("GATEWAY_JWT_SECRET")?;
        if jwt_secret.len() < 32 {
            anyhow::bail!(
                "GATEWAY_JWT_SECRET must be at least 32 characters (generate with `openssl rand -hex 32`)"
            );
        }

        let token_ttl_secs = env::var("GATEWAY_TOKEN_TTL")
            .ok()
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(300)
            .clamp(60, 3600);

        let max_blob_bytes = env::var("MAX_BLOB_BYTES")
            .ok()
            .and_then(|value| value.parse::<usize>().ok())
            .unwrap_or(2 * 1024 * 1024)
            .clamp(1024, 16 * 1024 * 1024);

        let origins = env::var("ALLOWED_ORIGINS").unwrap_or_else(|_| DEFAULT_ORIGINS.join(","));
        let allowed_origins = origins
            .split(',')
            .map(str::trim)
            .filter(|origin| !origin.is_empty())
            .map(str::to_string)
            .collect::<Vec<_>>();
        if allowed_origins.is_empty() {
            anyhow::bail!("ALLOWED_ORIGINS must contain at least one origin");
        }

        Ok(Self {
            bind_addr,
            pb_url,
            pb_admin_email: required("PB_ADMIN_EMAIL")?,
            pb_admin_password: required("PB_ADMIN_PASSWORD")?,
            pb_users_collection,
            pb_sync_collection,
            pb_devices_collection,
            jwt_secret,
            token_ttl_secs,
            max_blob_bytes,
            allowed_origins,
        })
    }
}

fn required(key: &str) -> anyhow::Result<String> {
    env::var(key).with_context(|| format!("missing required environment variable {key}"))
}

fn validate_collection_name(name: &str) -> anyhow::Result<()> {
    if name.is_empty()
        || name.len() > 64
        || !name
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
    {
        anyhow::bail!("invalid PocketBase collection name: {name}");
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Shared state
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct AppState {
    cfg: Arc<Config>,
    http: reqwest::Client,
    admin: Arc<Mutex<AdminCache>>,
}

#[derive(Default)]
struct AdminCache {
    token: Option<String>,
    expires_at: Option<Instant>,
}

impl AppState {
    fn new(cfg: Config) -> anyhow::Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent(concat!("hebrow-gateway/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(15))
            .connect_timeout(Duration::from_secs(5))
            // PocketBase API calls should never redirect; refusing redirects
            // avoids leaking the admin Authorization header to another host.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .context("failed to build HTTP client")?;
        Ok(Self {
            cfg: Arc::new(cfg),
            http,
            admin: Arc::new(Mutex::new(AdminCache::default())),
        })
    }
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

#[derive(Debug)]
enum ApiError {
    Unauthorized(&'static str),
    BadRequest(String),
    NotFound(&'static str),
    PayloadTooLarge(String),
    Upstream,
    Internal,
}

impl ApiError {
    fn upstream(context: &str, error: impl std::fmt::Display) -> Self {
        tracing::error!(context, error = %error, "upstream request failed");
        Self::Upstream
    }

    fn internal(context: &str, error: impl std::fmt::Display) -> Self {
        tracing::error!(context, error = %error, "internal error");
        Self::Internal
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::Unauthorized(message) => (
                StatusCode::UNAUTHORIZED,
                "unauthorized",
                message.to_string(),
            ),
            Self::BadRequest(message) => (StatusCode::BAD_REQUEST, "bad_request", message),
            Self::NotFound(message) => (StatusCode::NOT_FOUND, "not_found", message.to_string()),
            Self::PayloadTooLarge(message) => {
                (StatusCode::PAYLOAD_TOO_LARGE, "payload_too_large", message)
            }
            Self::Upstream => (
                StatusCode::BAD_GATEWAY,
                "upstream_error",
                "upstream service unavailable".to_string(),
            ),
            Self::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "internal error".to_string(),
            ),
        };

        let mut response =
            (status, Json(json!({ "error": code, "message": message }))).into_response();
        if status == StatusCode::UNAUTHORIZED {
            response
                .headers_mut()
                .insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
        }
        response
    }
}

// ---------------------------------------------------------------------------
// Gateway tokens
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Claims {
    sub: String,
    iss: String,
    aud: String,
    iat: u64,
    exp: u64,
    jti: String,
    scope: String,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn issue_token(cfg: &Config, user_id: &str) -> Result<(String, u64), ApiError> {
    let now = now_secs();
    let claims = Claims {
        sub: user_id.to_string(),
        iss: ISSUER.to_string(),
        aud: AUDIENCE.to_string(),
        iat: now,
        exp: now.saturating_add(cfg.token_ttl_secs),
        jti: Uuid::new_v4().to_string(),
        scope: "sync".to_string(),
    };
    let token = encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(cfg.jwt_secret.as_bytes()),
    )
    .map_err(|error| ApiError::internal("sign gateway token", error))?;
    Ok((token, cfg.token_ttl_secs))
}

fn verify_token(cfg: &Config, token: &str) -> Result<Claims, ApiError> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.set_issuer(&[ISSUER]);
    validation.set_audience(&[AUDIENCE]);
    validation.leeway = 5;
    validation.validate_exp = true;

    let data = decode::<Claims>(
        token,
        &DecodingKey::from_secret(cfg.jwt_secret.as_bytes()),
        &validation,
    )
    .map_err(|_| ApiError::Unauthorized("invalid or expired gateway token"))?;

    if data.claims.scope != "sync" {
        return Err(ApiError::Unauthorized("token scope is not valid"));
    }
    Ok(data.claims)
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?.trim();
    let (scheme, token) = value.split_once(' ')?;
    if scheme.eq_ignore_ascii_case("bearer") {
        let token = token.trim();
        if !token.is_empty() {
            return Some(token);
        }
    }
    None
}

async fn require_auth(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let token =
        bearer(request.headers()).ok_or(ApiError::Unauthorized("missing gateway bearer token"))?;
    let claims = verify_token(&state.cfg, token)?;
    request.extensions_mut().insert(claims);
    Ok(next.run(request).await)
}

// ---------------------------------------------------------------------------
// API types
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
struct UserInfo {
    id: String,
    email: String,
    verified: bool,
}

#[derive(Debug, Serialize)]
struct AuthorizeResponse {
    token: String,
    token_type: &'static str,
    expires_in: u64,
    user: UserInfo,
}

#[derive(Debug, Serialize)]
struct ListResponse<T> {
    count: usize,
    items: Vec<T>,
}

#[derive(Debug, Serialize)]
struct SyncItem {
    record_id: String,
    device_id: String,
    device_name: String,
    kind: String,
    blob: Value,
    blob_version: i64,
    size_bytes: i64,
    client_updated_at: Option<String>,
    server_updated_at: String,
}

#[derive(Debug, Serialize)]
struct SyncAck {
    record_id: String,
    device_id: String,
    device_name: String,
    kind: String,
    blob_version: i64,
    size_bytes: i64,
    client_updated_at: Option<String>,
    server_updated_at: String,
}

impl From<SyncItem> for SyncAck {
    fn from(item: SyncItem) -> Self {
        Self {
            record_id: item.record_id,
            device_id: item.device_id,
            device_name: item.device_name,
            kind: item.kind,
            blob_version: item.blob_version,
            size_bytes: item.size_bytes,
            client_updated_at: item.client_updated_at,
            server_updated_at: item.server_updated_at,
        }
    }
}

#[derive(Debug, Serialize)]
struct DeviceItem {
    record_id: String,
    device_id: String,
    device_name: String,
    platform: String,
    app_version: String,
    last_seen: String,
    server_updated_at: String,
}

impl DeviceItem {
    fn from_record(record: &Value) -> Option<Self> {
        let object = record.as_object()?;
        let text = |key: &str| {
            object
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string()
        };
        Some(Self {
            record_id: text("id"),
            device_id: text("device_id"),
            device_name: text("device_name"),
            platform: text("platform"),
            app_version: text("app_version"),
            last_seen: text("last_seen"),
            server_updated_at: text("updated"),
        })
    }
}

#[derive(Debug, Deserialize)]
struct SyncPutRequest {
    device_id: String,
    #[serde(default)]
    device_name: String,
    #[serde(default = "default_kind")]
    kind: String,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    app_version: Option<String>,
    blob: Value,
    #[serde(default)]
    client_updated_at: Option<String>,
}

fn default_kind() -> String {
    "session".to_string()
}

#[derive(Debug, Deserialize)]
struct DeviceRegisterRequest {
    device_id: String,
    #[serde(default)]
    device_name: String,
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    app_version: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct FilterQuery {
    device_id: Option<String>,
    kind: Option<String>,
}

struct ValidatedBlob {
    version: u64,
    size_bytes: i64,
}

fn map_sync(record: &Value) -> Option<SyncItem> {
    let object = record.as_object()?;
    let text = |key: &str| {
        object
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    Some(SyncItem {
        record_id: text("id"),
        device_id: text("device_id"),
        device_name: text("device_name"),
        kind: text("kind"),
        blob: object.get("blob").cloned().unwrap_or(Value::Null),
        blob_version: object
            .get("blob_version")
            .and_then(Value::as_i64)
            .unwrap_or(BLOB_VERSION as i64),
        size_bytes: object
            .get("size_bytes")
            .and_then(Value::as_i64)
            .unwrap_or_default(),
        client_updated_at: object
            .get("client_updated_at")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_string),
        server_updated_at: text("updated"),
    })
}

// ---------------------------------------------------------------------------
// Handlers: health & authorization
// ---------------------------------------------------------------------------

async fn healthz() -> Json<Value> {
    Json(json!({
        "status": "ok",
        "service": "hebrow-gateway",
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

async fn readyz(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let url = pb_url(&state.cfg, "/api/health");
    let response = state
        .http
        .get(&url)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|error| ApiError::upstream("pocketbase health check", error))?;
    if !response.status().is_success() {
        tracing::warn!(status = %response.status(), "pocketbase is not ready");
        return Err(ApiError::Upstream);
    }
    Ok(Json(json!({ "status": "ready" })))
}

async fn authorize(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<AuthorizeResponse>, ApiError> {
    let pb_token =
        bearer(&headers).ok_or(ApiError::Unauthorized("missing PocketBase bearer token"))?;
    let user = validate_pb_user(&state, pb_token).await?;
    let (token, expires_in) = issue_token(&state.cfg, &user.id)?;
    Ok(Json(AuthorizeResponse {
        token,
        token_type: "Bearer",
        expires_in,
        user,
    }))
}

async fn validate_pb_user(state: &AppState, pb_token: &str) -> Result<UserInfo, ApiError> {
    let path = format!(
        "/api/collections/{}/auth-refresh",
        state.cfg.pb_users_collection
    );
    let response = pb_send(state, Method::POST, &path, Some(pb_token), None).await?;
    let status = response.status();

    if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN) {
        return Err(ApiError::Unauthorized(
            "invalid or expired PocketBase token",
        ));
    }
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        tracing::error!(
            %status,
            detail = %truncate(&detail, 400),
            "pocketbase auth-refresh failed"
        );
        return Err(ApiError::Upstream);
    }

    let value: Value = response
        .json()
        .await
        .map_err(|error| ApiError::upstream("decode auth-refresh response", error))?;
    let record = value.get("record").ok_or_else(|| {
        tracing::error!("pocketbase auth-refresh response missing record");
        ApiError::Upstream
    })?;
    let id = record
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim();
    if id.is_empty() {
        tracing::error!("pocketbase auth-refresh record missing id");
        return Err(ApiError::Upstream);
    }
    let email = record
        .get("email")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let verified = record
        .get("verified")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    Ok(UserInfo {
        id: id.to_string(),
        email,
        verified,
    })
}

// ---------------------------------------------------------------------------
// Handlers: encrypted sync blobs
// ---------------------------------------------------------------------------

async fn list_sync(
    State(state): State<AppState>,
    Extension(claims): Extension<Claims>,
    Query(query): Query<FilterQuery>,
) -> Result<Json<ListResponse<SyncItem>>, ApiError> {
    let mut filter = format!("(user='{}')", pb_escape(&claims.sub));
    if let Some(device_id) = query.device_id.as_deref() {
        let device_id = validated_device_id(device_id)?;
        filter.push_str(&format!(" && device_id='{}'", pb_escape(&device_id)));
    }
    if let Some(kind) = query.kind.as_deref() {
        let kind = validated_kind(kind)?;
        filter.push_str(&format!(" && kind='{}'", pb_escape(&kind)));
    }

    let records = pb_admin_list(&state, &state.cfg.pb_sync_collection, &filter, 500).await?;
    let items = records.iter().filter_map(map_sync).collect::<Vec<_>>();
    let count = items.len();
    Ok(Json(ListResponse { count, items }))
}

async fn get_sync(
    State(state): State<AppState>,
    Extension(claims): Extension<Claims>,
    Path(device_id): Path<String>,
    Query(query): Query<FilterQuery>,
) -> Result<Json<ListResponse<SyncItem>>, ApiError> {
    let device_id = validated_device_id(&device_id)?;
    let mut filter = format!(
        "(user='{}' && device_id='{}')",
        pb_escape(&claims.sub),
        pb_escape(&device_id)
    );
    if let Some(kind) = query.kind.as_deref() {
        let kind = validated_kind(kind)?;
        filter.push_str(&format!(" && kind='{}'", pb_escape(&kind)));
    }

    let records = pb_admin_list(&state, &state.cfg.pb_sync_collection, &filter, 500).await?;
    let items = records.iter().filter_map(map_sync).collect::<Vec<_>>();
    if items.is_empty() {
        return Err(ApiError::NotFound("no sync data for this device"));
    }
    let count = items.len();
    Ok(Json(ListResponse { count, items }))
}

async fn put_sync(
    State(state): State<AppState>,
    Extension(claims): Extension<Claims>,
    Json(request): Json<SyncPutRequest>,
) -> Result<Json<SyncAck>, ApiError> {
    let device_id = validated_device_id(&request.device_id)?;
    let kind = validated_kind(&request.kind)?;
    let device_name = validated_name(&request.device_name, &device_id);
    let client_updated_at = validated_timestamp(request.client_updated_at.as_deref())?;
    let blob = validate_blob(&request.blob, state.cfg.max_blob_bytes)?;
    let platform = validated_short(request.platform.as_deref(), 32);
    let app_version = validated_short(request.app_version.as_deref(), 32);

    let item = upsert_sync(
        &state,
        &claims.sub,
        &device_id,
        &device_name,
        &kind,
        &request.blob,
        blob.version,
        blob.size_bytes,
        client_updated_at.as_deref(),
    )
    .await?;

    // Device metadata is best-effort: a failure here must not fail the sync.
    if let Err(error) = upsert_device(
        &state,
        &claims.sub,
        &device_id,
        &device_name,
        platform.as_deref(),
        app_version.as_deref(),
    )
    .await
    {
        tracing::warn!(error = ?error, "device metadata upsert failed");
    }

    Ok(Json(SyncAck::from(item)))
}

async fn delete_sync(
    State(state): State<AppState>,
    Extension(claims): Extension<Claims>,
    Path(device_id): Path<String>,
    Query(query): Query<FilterQuery>,
) -> Result<Json<Value>, ApiError> {
    let device_id = validated_device_id(&device_id)?;
    let mut filter = format!(
        "(user='{}' && device_id='{}')",
        pb_escape(&claims.sub),
        pb_escape(&device_id)
    );
    if let Some(kind) = query.kind.as_deref() {
        let kind = validated_kind(kind)?;
        filter.push_str(&format!(" && kind='{}'", pb_escape(&kind)));
    }

    let deleted = delete_matching(&state, &state.cfg.pb_sync_collection, &filter).await?;
    Ok(Json(json!({
        "device_id": device_id,
        "deleted": deleted,
    })))
}

#[allow(clippy::too_many_arguments)]
async fn upsert_sync(
    state: &AppState,
    user_id: &str,
    device_id: &str,
    device_name: &str,
    kind: &str,
    blob: &Value,
    blob_version: u64,
    size_bytes: i64,
    client_updated_at: Option<&str>,
) -> Result<SyncItem, ApiError> {
    let filter = format!(
        "(user='{}' && device_id='{}' && kind='{}')",
        pb_escape(user_id),
        pb_escape(device_id),
        pb_escape(kind)
    );
    let body = json!({
        "user": user_id,
        "device_id": device_id,
        "device_name": device_name,
        "kind": kind,
        "blob": blob,
        "blob_version": blob_version,
        "size_bytes": size_bytes,
        "client_updated_at": client_updated_at.unwrap_or(""),
    });

    let record = pb_upsert(state, &state.cfg.pb_sync_collection, &filter, &body).await?;
    map_sync(&record).ok_or_else(|| {
        ApiError::internal(
            "map sync record",
            "unexpected PocketBase sync_blobs response",
        )
    })
}

// ---------------------------------------------------------------------------
// Handlers: devices
// ---------------------------------------------------------------------------

async fn list_devices(
    State(state): State<AppState>,
    Extension(claims): Extension<Claims>,
) -> Result<Json<ListResponse<DeviceItem>>, ApiError> {
    let filter = format!("(user='{}')", pb_escape(&claims.sub));
    let records = pb_admin_list(&state, &state.cfg.pb_devices_collection, &filter, 500).await?;
    let items = records
        .iter()
        .filter_map(DeviceItem::from_record)
        .collect::<Vec<_>>();
    let count = items.len();
    Ok(Json(ListResponse { count, items }))
}

async fn register_device(
    State(state): State<AppState>,
    Extension(claims): Extension<Claims>,
    Json(request): Json<DeviceRegisterRequest>,
) -> Result<Json<DeviceItem>, ApiError> {
    let device_id = validated_device_id(&request.device_id)?;
    let device_name = validated_name(&request.device_name, &device_id);
    let platform = validated_short(request.platform.as_deref(), 32);
    let app_version = validated_short(request.app_version.as_deref(), 32);

    let item = upsert_device(
        &state,
        &claims.sub,
        &device_id,
        &device_name,
        platform.as_deref(),
        app_version.as_deref(),
    )
    .await?;
    Ok(Json(item))
}

async fn delete_device(
    State(state): State<AppState>,
    Extension(claims): Extension<Claims>,
    Path(device_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let device_id = validated_device_id(&device_id)?;
    let filter = format!(
        "(user='{}' && device_id='{}')",
        pb_escape(&claims.sub),
        pb_escape(&device_id)
    );

    let deleted_sync_records =
        delete_matching(&state, &state.cfg.pb_sync_collection, &filter).await?;
    let deleted_devices =
        delete_matching(&state, &state.cfg.pb_devices_collection, &filter).await?;

    Ok(Json(json!({
        "device_id": device_id,
        "deleted_sync_records": deleted_sync_records,
        "deleted_devices": deleted_devices,
    })))
}

async fn upsert_device(
    state: &AppState,
    user_id: &str,
    device_id: &str,
    device_name: &str,
    platform: Option<&str>,
    app_version: Option<&str>,
) -> Result<DeviceItem, ApiError> {
    let filter = format!(
        "(user='{}' && device_id='{}')",
        pb_escape(user_id),
        pb_escape(device_id)
    );
    let now = OffsetDateTime::now_utc()
        .format(&Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string());
    let body = json!({
        "user": user_id,
        "device_id": device_id,
        "device_name": device_name,
        "platform": platform.unwrap_or(""),
        "app_version": app_version.unwrap_or(""),
        "last_seen": now,
    });

    let record = pb_upsert(state, &state.cfg.pb_devices_collection, &filter, &body).await?;
    DeviceItem::from_record(&record).ok_or_else(|| {
        ApiError::internal(
            "map device record",
            "unexpected PocketBase devices response",
        )
    })
}

// ---------------------------------------------------------------------------
// PocketBase client
// ---------------------------------------------------------------------------

fn pb_url(cfg: &Config, path: &str) -> String {
    format!("{}{}", cfg.pb_url, path)
}

async fn pb_send(
    state: &AppState,
    method: Method,
    path: &str,
    token: Option<&str>,
    body: Option<&Value>,
) -> Result<reqwest::Response, ApiError> {
    let url = pb_url(&state.cfg, path);
    let mut builder = state
        .http
        .request(method, &url)
        .header(header::ACCEPT, "application/json");

    if let Some(token) = token {
        builder = builder.header(header::AUTHORIZATION, token);
    }
    if let Some(body) = body {
        builder = builder.json(body);
    }

    builder
        .send()
        .await
        .map_err(|error| ApiError::upstream("pocketbase request", error))
}

async fn pb_admin_login(state: &AppState) -> Result<String, ApiError> {
    let body = json!({
        "identity": state.cfg.pb_admin_email.as_str(),
        "password": state.cfg.pb_admin_password.as_str(),
    });

    // PocketBase v0.23+ stores superusers in `_superusers`. Fall back to the
    // legacy `/api/admins` endpoint for older installations.
    let mut response = pb_send(
        state,
        Method::POST,
        "/api/collections/_superusers/auth-with-password",
        None,
        Some(&body),
    )
    .await?;
    if response.status() == StatusCode::NOT_FOUND {
        response = pb_send(
            state,
            Method::POST,
            "/api/admins/auth-with-password",
            None,
            Some(&body),
        )
        .await?;
    }

    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        tracing::error!(
            %status,
            detail = %truncate(&detail, 300),
            "pocketbase superuser authentication failed"
        );
        return Err(ApiError::Upstream);
    }

    let value: Value = response
        .json()
        .await
        .map_err(|error| ApiError::upstream("decode pocketbase auth response", error))?;
    value
        .get("token")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| {
            tracing::error!("pocketbase auth response did not contain a token");
            ApiError::Upstream
        })
}

async fn pb_admin_token(state: &AppState) -> Result<String, ApiError> {
    {
        let cache = state.admin.lock().await;
        if let (Some(token), Some(expires_at)) = (cache.token.as_ref(), cache.expires_at) {
            if expires_at > Instant::now() + Duration::from_secs(60) {
                return Ok(token.clone());
            }
        }
    }

    let token = pb_admin_login(state).await?;
    let mut cache = state.admin.lock().await;
    cache.token = Some(token.clone());
    // Re-authenticate periodically even if PocketBase issued a long-lived
    // token. Cheap, and keeps credential rotation predictable.
    cache.expires_at = Some(Instant::now() + Duration::from_secs(25 * 60));
    Ok(token)
}

async fn pb_admin_invalidate(state: &AppState) {
    let mut cache = state.admin.lock().await;
    cache.token = None;
    cache.expires_at = None;
}

async fn pb_admin_send(
    state: &AppState,
    method: Method,
    path: &str,
    body: Option<&Value>,
) -> Result<reqwest::Response, ApiError> {
    let token = pb_admin_token(state).await?;
    let mut response = pb_send(state, method.clone(), path, Some(&token), body).await?;

    // A cached token may have been revoked or expired. Retry exactly once
    // with a fresh token.
    if response.status() == StatusCode::UNAUTHORIZED {
        pb_admin_invalidate(state).await;
        let token = pb_admin_token(state).await?;
        response = pb_send(state, method, path, Some(&token), body).await?;
    }
    Ok(response)
}

async fn pb_admin_json(
    state: &AppState,
    method: Method,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, ApiError> {
    let response = pb_admin_send(state, method, path, body).await?;
    let status = response.status();
    if !status.is_success() {
        let detail = response.text().await.unwrap_or_default();
        tracing::error!(
            %status,
            path,
            detail = %truncate(&detail, 400),
            "pocketbase admin request failed"
        );
        return Err(match status {
            StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => {
                ApiError::BadRequest("PocketBase rejected the request".to_string())
            }
            StatusCode::NOT_FOUND => ApiError::NotFound("record not found"),
            _ => ApiError::Upstream,
        });
    }

    response
        .json::<Value>()
        .await
        .map_err(|error| ApiError::upstream("decode pocketbase response", error))
}

async fn pb_admin_list(
    state: &AppState,
    collection: &str,
    filter: &str,
    per_page: u16,
) -> Result<Vec<Value>, ApiError> {
    let per_page = per_page.clamp(1, 500);
    let per_page_string = per_page.to_string();
    let mut retried = false;

    loop {
        let token = pb_admin_token(state).await?;
        let url = pb_url(
            &state.cfg,
            &format!("/api/collections/{collection}/records"),
        );
        let response = state
            .http
            .get(&url)
            .query(&[
                ("page", "1"),
                ("perPage", per_page_string.as_str()),
                ("filter", filter),
                ("sort", "-updated"),
                ("skipTotal", "1"),
            ])
            .header(header::AUTHORIZATION, &token)
            .header(header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|error| ApiError::upstream("pocketbase list request", error))?;

        let status = response.status();
        if status == StatusCode::UNAUTHORIZED && !retried {
            retried = true;
            pb_admin_invalidate(state).await;
            continue;
        }
        if !status.is_success() {
            let detail = response.text().await.unwrap_or_default();
            tracing::error!(
                %status,
                collection,
                detail = %truncate(&detail, 400),
                "pocketbase list failed"
            );
            return Err(ApiError::Upstream);
        }

        let value: Value = response
            .json()
            .await
            .map_err(|error| ApiError::upstream("decode pocketbase list", error))?;
        return Ok(value
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default());
    }
}

async fn pb_admin_delete(
    state: &AppState,
    collection: &str,
    record_id: &str,
) -> Result<bool, ApiError> {
    if !valid_pb_id(record_id) {
        return Err(ApiError::BadRequest(
            "invalid PocketBase record id".to_string(),
        ));
    }
    let response = pb_admin_send(
        state,
        Method::DELETE,
        &format!("/api/collections/{collection}/records/{record_id}"),
        None,
    )
    .await?;
    let status = response.status();
    Ok(status.is_success() || status == StatusCode::NOT_FOUND)
}

/// Insert-or-update a PocketBase record matched by `filter`.
///
/// The unique indexes in `pb_schema.json` make concurrent creates fail with a
/// 400; in that case we re-read the winning row and PATCH it instead.
async fn pb_upsert(
    state: &AppState,
    collection: &str,
    filter: &str,
    body: &Value,
) -> Result<Value, ApiError> {
    let existing = pb_admin_list(state, collection, filter, 1).await?;
    let existing_id = existing
        .first()
        .and_then(|record| record.get("id"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let (method, path) = match existing_id {
        Some(id) => (
            Method::PATCH,
            format!("/api/collections/{collection}/records/{id}"),
        ),
        None => (
            Method::POST,
            format!("/api/collections/{collection}/records"),
        ),
    };

    match pb_admin_json(state, method.clone(), &path, Some(body)).await {
        Ok(value) => Ok(value),
        Err(ApiError::BadRequest(_)) if method == Method::POST => {
            let existing = pb_admin_list(state, collection, filter, 1).await?;
            let id = existing
                .first()
                .and_then(|record| record.get("id"))
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ApiError::BadRequest("record already exists but could not be read".to_string())
                })?;
            pb_admin_json(
                state,
                Method::PATCH,
                &format!("/api/collections/{collection}/records/{id}"),
                Some(body),
            )
            .await
        }
        Err(ApiError::NotFound(_)) if method == Method::PATCH => {
            pb_admin_json(
                state,
                Method::POST,
                &format!("/api/collections/{collection}/records"),
                Some(body),
            )
            .await
        }
        Err(error) => Err(error),
    }
}

async fn delete_matching(
    state: &AppState,
    collection: &str,
    filter: &str,
) -> Result<usize, ApiError> {
    let mut deleted = 0usize;
    // Hard cap (40 x 500 = 20k rows) so a misbehaving upstream cannot spin here.
    for _ in 0..40 {
        let records = pb_admin_list(state, collection, filter, 500).await?;
        if records.is_empty() {
            break;
        }
        let fetched = records.len();
        for record in records {
            if let Some(record_id) = record.get("id").and_then(Value::as_str) {
                if pb_admin_delete(state, collection, record_id).await? {
                    deleted += 1;
                }
            }
        }
        if fetched < 500 {
            break;
        }
    }
    Ok(deleted)
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

fn validate_blob(blob: &Value, max_bytes: usize) -> Result<ValidatedBlob, ApiError> {
    let object = blob
        .as_object()
        .ok_or_else(|| ApiError::BadRequest("blob must be a JSON object".to_string()))?;

    let version = object
        .get("version")
        .and_then(Value::as_u64)
        .ok_or_else(|| ApiError::BadRequest("blob.version must be a number".to_string()))?;
    if version != BLOB_VERSION {
        return Err(ApiError::BadRequest(format!(
            "unsupported blob.version {version}; expected {BLOB_VERSION}"
        )));
    }

    let salt = object
        .get("salt")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::BadRequest("blob.salt must be a base64 string".to_string()))?;
    let nonce = object
        .get("nonce")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::BadRequest("blob.nonce must be a base64 string".to_string()))?;
    let ciphertext = object
        .get("ciphertext")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            ApiError::BadRequest("blob.ciphertext must be a base64 string".to_string())
        })?;

    let salt = B64
        .decode(salt)
        .map_err(|_| ApiError::BadRequest("blob.salt is not valid base64".to_string()))?;
    if salt.len() != 16 {
        return Err(ApiError::BadRequest(
            "blob.salt must decode to 16 bytes".to_string(),
        ));
    }

    let nonce = B64
        .decode(nonce)
        .map_err(|_| ApiError::BadRequest("blob.nonce is not valid base64".to_string()))?;
    if nonce.len() != 12 {
        return Err(ApiError::BadRequest(
            "blob.nonce must decode to 12 bytes".to_string(),
        ));
    }

    let ciphertext = B64
        .decode(ciphertext)
        .map_err(|_| ApiError::BadRequest("blob.ciphertext is not valid base64".to_string()))?;
    if ciphertext.len() < 16 {
        return Err(ApiError::BadRequest(
            "blob.ciphertext must include the 16-byte GCM tag".to_string(),
        ));
    }
    if ciphertext.len() > max_bytes {
        return Err(ApiError::PayloadTooLarge(format!(
            "encrypted payload exceeds {max_bytes} bytes"
        )));
    }

    Ok(ValidatedBlob {
        version,
        size_bytes: ciphertext.len() as i64,
    })
}

fn validated_device_id(raw: &str) -> Result<String, ApiError> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 128
        || !value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | ':'))
    {
        return Err(ApiError::BadRequest(
            "device_id must be 1-128 characters of [A-Za-z0-9_.:-]".to_string(),
        ));
    }
    Ok(value.to_string())
}

fn validated_kind(raw: &str) -> Result<String, ApiError> {
    let value = raw.trim();
    if value.is_empty()
        || value.len() > 32
        || !value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_'))
    {
        return Err(ApiError::BadRequest(
            "kind must be 1-32 characters of [A-Za-z0-9_-]".to_string(),
        ));
    }
    Ok(value.to_ascii_lowercase())
}

fn validated_name(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw.chars().filter(|ch| !ch.is_control()).take(64).collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned.to_string()
    }
}

fn validated_short(raw: Option<&str>, max: usize) -> Option<String> {
    let cleaned: String = raw?
        .chars()
        .filter(|ch| !ch.is_control())
        .take(max)
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned.to_string())
    }
}

fn validated_timestamp(raw: Option<&str>) -> Result<Option<String>, ApiError> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    if raw.len() > 40 {
        return Err(ApiError::BadRequest(
            "client_updated_at is too long".to_string(),
        ));
    }
    OffsetDateTime::parse(raw, &Rfc3339)
        .map_err(|_| ApiError::BadRequest("client_updated_at must be RFC3339".to_string()))?;
    Ok(Some(raw.to_string()))
}

/// Escape a value for PocketBase's filter expression syntax.
fn pb_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '\'' => out.push_str("\\'"),
            _ => out.push(ch),
        }
    }
    out
}

fn valid_pb_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= 32 && value.chars().all(|ch| ch.is_ascii_alphanumeric())
}

fn truncate(value: &str, max_chars: usize) -> &str {
    match value.char_indices().nth(max_chars) {
        Some((index, _)) => &value[..index],
        None => value,
    }
}

// ---------------------------------------------------------------------------
// Router / bootstrap
// ---------------------------------------------------------------------------

fn cors_layer(cfg: &Config) -> CorsLayer {
    let mut cors = CorsLayer::new()
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::ACCEPT])
        .max_age(Duration::from_secs(600));

    if cfg.allowed_origins.iter().any(|origin| origin == "*") {
        cors = cors.allow_origin(Any);
    } else {
        let origins: Vec<HeaderValue> = cfg
            .allowed_origins
            .iter()
            .filter_map(|origin| origin.parse::<HeaderValue>().ok())
            .collect();
        cors = cors.allow_origin(tower_http::cors::AllowOrigin::list(origins));
    }
    cors
}

fn build_router(state: AppState) -> Router {
    let protected = Router::new()
        .route("/api/devices", get(list_devices).post(register_device))
        .route("/api/devices/{device_id}", delete(delete_device))
        .route("/api/sync", get(list_sync).put(put_sync))
        .route("/api/sync/{device_id}", get(get_sync).delete(delete_sync))
        .layer(middleware::from_fn_with_state(state.clone(), require_auth));

    // Blobs are base64 inside JSON, so allow ~2x the decoded limit.
    let body_limit = state
        .cfg
        .max_blob_bytes
        .saturating_mul(2)
        .saturating_add(64 * 1024);

    Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .route("/api/authorize", post(authorize))
        .merge(protected)
        .layer(DefaultBodyLimit::max(body_limit))
        .layer(TraceLayer::new_for_http())
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(cors_layer(&state.cfg))
        .with_state(state)
}

fn init_tracing() {
    use tracing_subscriber::{fmt, EnvFilter};

    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("hebrow_gateway=info,tower_http=info"));
    let _ = fmt()
        .with_env_filter(filter)
        .with_target(false)
        .compact()
        .try_init();
}

async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(error) = tokio::signal::ctrl_c().await {
            tracing::error!(%error, "failed to install Ctrl+C handler");
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(error) => tracing::error!(%error, "failed to install SIGTERM handler"),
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
async fn main() -> anyhow::Result<()> {
    let _ = dotenvy::dotenv();
    init_tracing();

    let config = Config::from_env()?;
    let bind_addr = config.bind_addr;
    let state = AppState::new(config)?;
    let app = build_router(state);

    let listener = TcpListener::bind(bind_addr)
        .await
        .with_context(|| format!("failed to bind {bind_addr}"))?;
    tracing::info!(%bind_addr, "hebrow-gateway listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .context("gateway server failed")?;

    tracing::info!("hebrow-gateway stopped");
    Ok(())
}
