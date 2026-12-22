use std::{collections::HashMap, future::Future, sync::Arc};

use anyhow::Result;
use async_graphql::OutputType;
use chrono::{Duration, Utc};
use common_utils::ryot_log;
use database_models::{application_cache, prelude::ApplicationCache};
use dependent_models::{
    ApplicationCacheKey, ApplicationCacheValue, CachedResponse, ExpireCacheKeyInput,
    GetCacheKeyResponse,
};
use itertools::Itertools;
use sea_orm::{
    ActiveModelTrait, ActiveValue, ColumnTrait, ConnectionTrait, EntityTrait, IntoActiveModel,
    ModelTrait, QueryFilter, QuerySelect, Select, TransactionTrait, sea_query::OnConflict,
};
use serde::de::DeserializeOwned;
use supporting_service::SupportingService;
use uuid::Uuid;

fn get_expiry_for_key(ss: &Arc<SupportingService>, key: &ApplicationCacheKey) -> Duration {
    match key {
        ApplicationCacheKey::UserTwoFactorRateLimit { .. } => Duration::seconds(5),

        ApplicationCacheKey::LogDownloadToken { .. } => Duration::minutes(1),

        ApplicationCacheKey::UserTwoFactorLoginChallenge { .. } => Duration::minutes(5),

        ApplicationCacheKey::MediaTranslationInProgress { .. } => Duration::minutes(15),

        ApplicationCacheKey::OidcAuthorizationSession { .. } => Duration::minutes(10),

        ApplicationCacheKey::UserPasswordChangeSession { .. } => Duration::minutes(30),

        ApplicationCacheKey::SpotifyAccessToken => Duration::minutes(50),

        ApplicationCacheKey::CoreDetails
        | ApplicationCacheKey::PeopleSearch { .. }
        | ApplicationCacheKey::UserAnalytics { .. }
        | ApplicationCacheKey::UserPeopleList { .. }
        | ApplicationCacheKey::MetadataSearch { .. }
        | ApplicationCacheKey::UserMetadataList { .. }
        | ApplicationCacheKey::UserWorkoutsList { .. }
        | ApplicationCacheKey::UserExercisesList { .. }
        | ApplicationCacheKey::UserTwoFactorSetup { .. }
        | ApplicationCacheKey::MetadataGroupSearch { .. }
        | ApplicationCacheKey::UserMeasurementsList { .. }
        | ApplicationCacheKey::UserMetadataGroupsList { .. }
        | ApplicationCacheKey::UserCollectionContents { .. }
        | ApplicationCacheKey::UserWorkoutTemplatesList { .. }
        | ApplicationCacheKey::EntityRecentlyConsumed { .. }
        | ApplicationCacheKey::UserMetadataRecommendations { .. } => Duration::hours(1),

        ApplicationCacheKey::MetadataProgressUpdateCompletedCache { .. } => {
            Duration::hours(ss.config.server.progress_update_threshold)
        }

        ApplicationCacheKey::GenreDetails { .. }
        | ApplicationCacheKey::PersonDetails { .. }
        | ApplicationCacheKey::MetadataDetails { .. }
        | ApplicationCacheKey::UserPersonDetails { .. }
        | ApplicationCacheKey::UserWorkoutDetails { .. }
        | ApplicationCacheKey::UserMetadataDetails { .. }
        | ApplicationCacheKey::UserCollectionsList { .. }
        | ApplicationCacheKey::MetadataGroupDetails { .. }
        | ApplicationCacheKey::UserAnalyticsParameters { .. }
        | ApplicationCacheKey::UserMetadataGroupDetails { .. }
        | ApplicationCacheKey::UserWorkoutTemplateDetails { .. } => Duration::hours(8),

        ApplicationCacheKey::TrendingMetadataIds
        | ApplicationCacheKey::MetadataLookup { .. }
        | ApplicationCacheKey::TmdbMultiSearch { .. }
        | ApplicationCacheKey::TmdbEpisodeShowId { .. }
        | ApplicationCacheKey::TvdbEpisodeShowId { .. }
        | ApplicationCacheKey::TmdbEpisodeShowIdByExternalIds { .. }
        | ApplicationCacheKey::YoutubeMusicSongListened { .. }
        | ApplicationCacheKey::CollectionRecommendations { .. }
        | ApplicationCacheKey::UserMetadataRecommendationsSet { .. } => Duration::days(1),

        ApplicationCacheKey::IgdbSettings
        | ApplicationCacheKey::TmdbSettings
        | ApplicationCacheKey::ListennotesSettings => Duration::days(5),

        ApplicationCacheKey::TvdbSettings => Duration::days(7),

        ApplicationCacheKey::UserFilterPresets { .. }
        | ApplicationCacheKey::MetadataProgressUpdateInProgressCache { .. } => Duration::days(60),

        ApplicationCacheKey::UserSession { .. } => {
            Duration::days(ss.config.users.token_valid_for_days.into())
        }
    }
}

fn should_respect_version(key: &ApplicationCacheKey) -> bool {
    matches!(
        key,
        ApplicationCacheKey::CoreDetails
            | ApplicationCacheKey::IgdbSettings
            | ApplicationCacheKey::TmdbSettings
            | ApplicationCacheKey::TvdbSettings
            | ApplicationCacheKey::SpotifyAccessToken
            | ApplicationCacheKey::ListennotesSettings
    )
}

async fn set_keys_with_custom_expiry<C: ConnectionTrait>(
    ss: &Arc<SupportingService>,
    db: &C,
    items: Vec<(ApplicationCacheKey, ApplicationCacheValue)>,
    custom_expiry: Option<Duration>,
) -> Result<HashMap<ApplicationCacheKey, Uuid>> {
    if items.is_empty() {
        return Ok(HashMap::new());
    }
    let now = Utc::now();
    let mut response = HashMap::new();
    for (key, value) in items {
        let version = should_respect_version(&key).then(|| ss.server_start_time.to_string());
        let key_value = serde_json::to_value(&key).unwrap();

        let user_id = key_value
            .as_object()
            .and_then(|obj| obj.values().next())
            .and_then(|variant_obj| variant_obj.get("user_id"))
            .and_then(|id| id.as_str())
            .map(|s| format!("-{s}"))
            .unwrap_or_default();

        let sanitized_key = format!("{key}{user_id}");

        let expires_at = match custom_expiry {
            Some(duration) => now + duration,
            None => now + get_expiry_for_key(ss, &key),
        };

        let to_insert = application_cache::ActiveModel {
            created_at: ActiveValue::Set(now),
            version: ActiveValue::Set(version),
            expires_at: ActiveValue::Set(expires_at),
            sanitized_key: ActiveValue::Set(sanitized_key.clone()),
            value: ActiveValue::Set(serde_json::to_value(&value).unwrap()),
            key: ActiveValue::Set(serde_json::to_string(&key_value).unwrap()),
            ..Default::default()
        };
        let inserted = ApplicationCache::insert(to_insert)
            .on_conflict(
                OnConflict::column(application_cache::Column::Key)
                    .update_columns([
                        application_cache::Column::Value,
                        application_cache::Column::Version,
                        application_cache::Column::ExpiresAt,
                        application_cache::Column::CreatedAt,
                        application_cache::Column::SanitizedKey,
                    ])
                    .to_owned(),
            )
            .exec(db)
            .await?;
        let insert_id = inserted.last_insert_id;
        ryot_log!(
            debug,
            "Inserted application cache {sanitized_key}: {insert_id}"
        );
        response.insert(key, insert_id);
    }
    Ok(response)
}

pub async fn set_keys(
    ss: &Arc<SupportingService>,
    items: Vec<(ApplicationCacheKey, ApplicationCacheValue)>,
) -> Result<HashMap<ApplicationCacheKey, Uuid>> {
    set_keys_with_custom_expiry(ss, &ss.db, items, None).await
}

pub async fn set_key(
    ss: &Arc<SupportingService>,
    key: ApplicationCacheKey,
    value: ApplicationCacheValue,
) -> Result<Uuid> {
    let response = set_keys(ss, vec![(key.clone(), value)]).await?;
    let uuid = response.get(&key).unwrap().to_owned();
    Ok(uuid)
}

pub async fn set_key_with_connection<C: ConnectionTrait>(
    ss: &Arc<SupportingService>,
    db: &C,
    key: ApplicationCacheKey,
    value: ApplicationCacheValue,
    duration: Option<Duration>,
) -> Result<Uuid> {
    let response =
        set_keys_with_custom_expiry(ss, db, vec![(key.clone(), value)], duration).await?;
    let uuid = response.get(&key).unwrap().to_owned();
    Ok(uuid)
}

pub fn valid_cache_query(
    ss: &Arc<SupportingService>,
    keys: &[ApplicationCacheKey],
) -> Select<ApplicationCache> {
    let string_keys = keys
        .iter()
        .map(|k| serde_json::to_string(k).unwrap())
        .collect_vec();
    ApplicationCache::find()
        .filter(application_cache::Column::Key.is_in(string_keys))
        .filter(application_cache::Column::ExpiresAt.gt(Utc::now()))
        .filter(
            application_cache::Column::Version
                .is_null()
                .or(application_cache::Column::Version.eq(ss.server_start_time.to_string())),
        )
}

pub async fn get_values(
    ss: &Arc<SupportingService>,
    keys: Vec<ApplicationCacheKey>,
) -> Result<HashMap<ApplicationCacheKey, GetCacheKeyResponse>> {
    let caches = valid_cache_query(ss, &keys)
        .select_only()
        .columns([
            application_cache::Column::Id,
            application_cache::Column::Key,
            application_cache::Column::Value,
        ])
        .into_tuple::<(Uuid, String, serde_json::Value)>()
        .all(&ss.db)
        .await?;

    let mut values = HashMap::new();
    for (id, key, value) in caches {
        values.insert(
            serde_json::from_str(&key).unwrap(),
            GetCacheKeyResponse {
                id,
                value: serde_json::from_value(value)?,
            },
        );
    }
    Ok(values)
}

pub async fn get_value<T: DeserializeOwned>(
    ss: &Arc<SupportingService>,
    key: ApplicationCacheKey,
) -> Option<(Uuid, T)> {
    let caches = get_values(ss, vec![key.clone()]).await.ok()?;
    let value = caches.get(&key)?;
    let db_value = serde_json::to_value(&value.value).ok()?;
    let db_value = db_value
        .get(key.to_string())
        .and_then(|v| serde_json::from_value::<T>(v.to_owned()).ok())?;
    Some((value.id, db_value))
}

pub async fn get_value_for_update<T: DeserializeOwned, C: ConnectionTrait>(
    db: &C,
    key: &ApplicationCacheKey,
) -> Result<Option<(application_cache::Model, T)>> {
    let Some(cache) = ApplicationCache::find()
        .filter(application_cache::Column::Key.eq(serde_json::to_string(key)?))
        .filter(application_cache::Column::ExpiresAt.gt(Utc::now()))
        .lock_exclusive()
        .one(db)
        .await?
    else {
        return Ok(None);
    };
    let value = cache
        .value
        .get(key.to_string())
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("Invalid cache value"))?;
    Ok(Some((cache, serde_json::from_value(value)?)))
}

pub async fn replace_value_for_update<C: ConnectionTrait>(
    db: &C,
    cache: application_cache::Model,
    value: ApplicationCacheValue,
) -> Result<()> {
    let mut cache = cache.into_active_model();
    cache.value = ActiveValue::Set(serde_json::to_value(&value)?);
    cache.update(db).await?;
    Ok(())
}

pub async fn consume_value<T: DeserializeOwned>(
    ss: &Arc<SupportingService>,
    key: ApplicationCacheKey,
) -> Result<Option<T>> {
    let txn = ss.db.begin().await?;
    let Some((cache, value)) = get_value_for_update(&txn, &key).await? else {
        return Ok(None);
    };
    cache.delete(&txn).await?;
    txn.commit().await?;
    Ok(Some(value))
}

pub async fn get_or_set_with_callback<T, F, Fut>(
    ss: &Arc<SupportingService>,
    key: ApplicationCacheKey,
    cache_value_constructor: impl FnOnce(T) -> ApplicationCacheValue,
    generator: F,
) -> Result<CachedResponse<T>>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<T>>,
    T: DeserializeOwned + Clone + OutputType,
{
    if let Some((cache_id, response)) = get_value::<T>(ss, key.clone()).await {
        return Ok(CachedResponse { cache_id, response });
    }

    let response = generator().await?;
    let cache_id = set_key(ss, key, cache_value_constructor(response.clone())).await?;
    Ok(CachedResponse { cache_id, response })
}

pub async fn expire_key(ss: &Arc<SupportingService>, by: ExpireCacheKeyInput) -> Result<()> {
    let expired = ApplicationCache::update_many()
        .filter(application_cache::Column::ExpiresAt.gt(Utc::now()))
        .filter(match by.clone() {
            ExpireCacheKeyInput::ById(id) => application_cache::Column::Id.eq(id),
            ExpireCacheKeyInput::ByKey(key) => {
                application_cache::Column::Key.eq(serde_json::to_string(&key).unwrap())
            }
            ExpireCacheKeyInput::ByUser(user_id) => {
                application_cache::Column::SanitizedKey.like(format!("%-{user_id}"))
            }
            ExpireCacheKeyInput::BySanitizedKey { key, user_id } => {
                let sanitized_key = match (key, user_id) {
                    (key, None) => key.to_string(),
                    (key, Some(user_id)) => format!("{key}-{user_id}"),
                };
                application_cache::Column::SanitizedKey.eq(sanitized_key)
            }
        })
        .set(application_cache::ActiveModel {
            expires_at: ActiveValue::Set(Utc::now()),
            ..Default::default()
        })
        .exec(&ss.db)
        .await?;
    ryot_log!(debug, "Expired cache: {by:?}, response: {expired:?}");
    Ok(())
}
