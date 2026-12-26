use std::{path::Path as FsPath, result::Result as StdResult, sync::Arc};

use anyhow::Result;
use application_utils::AuthContext;
use async_graphql::http::{GraphQLPlaygroundConfig, playground_source};
use axum::{
    Extension, Json,
    body::Body,
    extract::{FromRequest, Multipart, Path, Request},
    http::{
        HeaderMap, HeaderValue, StatusCode,
        header::{CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE, PRAGMA},
    },
    response::{Html, IntoResponse},
};
use background_models::{ApplicationJob, SingleApplicationJob};
use common_utils::get_temporary_uploads_directory;
use config_definition::MaskedConfig;
use database_utils::check_token;
use dependent_models::{ApplicationCacheKey, EmptyCacheValue, ExpireCacheKeyInput};
use nanoid::nanoid;
use supporting_service::SupportingService;
use tokio::fs::{File, create_dir_all, write};
use tokio_util::io::ReaderStream;

pub async fn graphql_playground_handler() -> impl IntoResponse {
    Html(playground_source(GraphQLPlaygroundConfig::new(
        "/backend/graphql",
    )))
}

pub async fn config_handler(Extension(ss): Extension<Arc<SupportingService>>) -> impl IntoResponse {
    Json(ss.config.masked())
}

type UploadError = (StatusCode, Json<serde_json::Value>);

fn upload_error(status: StatusCode, message: impl Into<String>) -> UploadError {
    (status, Json(serde_json::json!({ "error": message.into() })))
}

fn sanitize_upload_file_name(file_name: Option<&str>) -> String {
    file_name
        .and_then(|name| FsPath::new(name).file_name())
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("file.png")
        .to_owned()
}

/// Upload a file to the temporary file system. Primarily to be used for uploading
/// import files.
pub async fn upload_file_handler(
    auth: AuthContext,
    Extension(ss): Extension<Arc<SupportingService>>,
    mut files: Multipart,
) -> Result<Json<serde_json::Value>, UploadError> {
    let (Some(_), Some(session_id)) = (auth.user_id, auth.session_id) else {
        return Err(upload_error(StatusCode::UNAUTHORIZED, "NO_SESSION_ID"));
    };
    if !auth.is_direct_session && !matches!(check_token(&session_id, true, &ss).await, Ok(true)) {
        return Err(upload_error(StatusCode::FORBIDDEN, "MUTATION_NOT_ALLOWED"));
    }
    let internal_error =
        |e: std::io::Error| upload_error(StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    let uploads_directory = get_temporary_uploads_directory();
    create_dir_all(&uploads_directory)
        .await
        .map_err(internal_error)?;
    let mut res = vec![];
    while let Some(file) = files
        .next_field()
        .await
        .map_err(|e| upload_error(e.status(), e.body_text()))?
    {
        let name = sanitize_upload_file_name(file.file_name());
        let data = file
            .bytes()
            .await
            .map_err(|e| upload_error(e.status(), e.body_text()))?;
        let path = uploads_directory.join(format!("{}-{}", nanoid!(), name));
        write(&path, data).await.map_err(internal_error)?;
        res.push(path.canonicalize().map_err(internal_error)?);
    }
    Ok(Json(serde_json::json!(res)))
}

fn is_multipart_content_type(value: &str) -> bool {
    value.split(';').next().is_some_and(|media_type| {
        media_type
            .trim()
            .eq_ignore_ascii_case("multipart/form-data")
    })
}

async fn read_webhook_payload(request: Request, limit: usize) -> StdResult<String, StatusCode> {
    let is_multipart = request
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(is_multipart_content_type);
    if !is_multipart {
        let bytes = axum::body::to_bytes(request.into_body(), limit)
            .await
            .map_err(|_| StatusCode::BAD_REQUEST)?;
        return String::from_utf8(bytes.to_vec()).map_err(|_| StatusCode::BAD_REQUEST);
    }
    let mut multipart = Multipart::from_request(request, &())
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?
    {
        if field.name() == Some("payload") {
            return field.text().await.map_err(|_| StatusCode::BAD_REQUEST);
        }
    }
    Err(StatusCode::BAD_REQUEST)
}

pub async fn integration_webhook_handler(
    Path(integration_slug): Path<String>,
    Extension(ss): Extension<Arc<SupportingService>>,
    request: Request,
) -> StdResult<(StatusCode, String), StatusCode> {
    let limit = 1024 * 1024 * ss.config.server.max_file_size_mb;
    let payload = read_webhook_payload(request, limit).await?;
    ss.perform_application_job(ApplicationJob::Single(
        SingleApplicationJob::ProcessIntegrationWebhook(integration_slug, payload),
    ))
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok((
        StatusCode::ACCEPTED,
        "Webhook queued for processing".to_owned(),
    ))
}

pub async fn download_logs_handler(
    Path(token): Path<String>,
    Extension(ss): Extension<Arc<SupportingService>>,
) -> StdResult<impl IntoResponse, StatusCode> {
    let key = ApplicationCacheKey::LogDownloadToken(token.clone());

    if cache_service::get_value::<EmptyCacheValue>(&ss, key.clone())
        .await
        .is_none()
    {
        return Err(StatusCode::UNAUTHORIZED);
    }

    cache_service::expire_key(&ss, ExpireCacheKeyInput::ByKey(Box::new(key)))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let file = File::open(&ss.log_file_path)
        .await
        .map_err(|_| StatusCode::NOT_FOUND)?;

    let file_size = file
        .metadata()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .len();

    let stream = ReaderStream::new(file);
    let body = Body::from_stream(stream);

    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_LENGTH, HeaderValue::from(file_size));
    headers.insert(PRAGMA, HeaderValue::from_static("no-cache"));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("text/plain"));
    headers.insert(
        CONTENT_DISPOSITION,
        HeaderValue::from_static(r#"attachment; filename="ryot.log""#),
    );

    Ok((headers, body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multipart_content_type_is_matched_case_insensitively() {
        assert!(is_multipart_content_type("multipart/form-data; boundary=x"));
        assert!(is_multipart_content_type("Multipart/Form-Data; boundary=x"));
        assert!(is_multipart_content_type(" multipart/form-data "));
    }

    #[test]
    fn upload_file_names_are_stripped_of_directories() {
        assert_eq!(
            sanitize_upload_file_name(Some("../config.json")),
            "config.json"
        );
        assert_eq!(sanitize_upload_file_name(Some("/etc/passwd")), "passwd");
        assert_eq!(sanitize_upload_file_name(Some("export.csv")), "export.csv");
        assert_eq!(sanitize_upload_file_name(Some("..")), "file.png");
        assert_eq!(sanitize_upload_file_name(None), "file.png");
    }

    #[test]
    fn other_content_types_are_not_multipart() {
        assert!(!is_multipart_content_type("application/json"));
        assert!(!is_multipart_content_type("multipart/mixed; boundary=x"));
        assert!(!is_multipart_content_type(
            "text/plain; note=multipart/form-data"
        ));
    }
}
