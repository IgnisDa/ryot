use std::sync::Arc;

use anyhow::{Result, bail};
use chrono::{DateTime, Duration, Utc};
use common_models::BackendError;
use common_utils::generate_session_id;
use database_models::{
    access_link, application_cache,
    prelude::{AccessLink, User},
    user,
};
use dependent_models::{
    ApplicationCacheKey, ApplicationCacheValue, ExpireCacheKeyInput, UserSessionValue,
};
use sea_orm::{
    ColumnTrait, DatabaseTransaction, EntityTrait, QueryFilter, QuerySelect, TransactionTrait,
    sea_query::Expr,
};
use supporting_service::SupportingService;

pub enum SessionSource {
    Login,
    AccessLink(String),
    ExistingSession(String),
}

async fn lock_active_link(
    txn: &DatabaseTransaction,
    user_id: &str,
    id: &str,
) -> Result<Option<Duration>> {
    let link = AccessLink::find_by_id(id)
        .select_only()
        .columns([
            access_link::Column::IsRevoked,
            access_link::Column::ExpiresOn,
        ])
        .filter(access_link::Column::UserId.eq(user_id))
        .lock_shared()
        .into_tuple::<(Option<bool>, Option<DateTime<Utc>>)>()
        .one(txn)
        .await?;
    let Some((revoked, expires_on)) = link else {
        bail!(BackendError::SessionExpired.to_string());
    };
    let now = Utc::now();
    if revoked.unwrap_or_default() || expires_on.is_some_and(|end| end <= now) {
        bail!(BackendError::SessionExpired.to_string());
    }
    Ok(expires_on.map(|end| end - now))
}

pub async fn create_session(
    ss: &Arc<SupportingService>,
    user_id: String,
    source: SessionSource,
) -> Result<String> {
    let txn = ss.db.begin().await?;
    let account = User::find_by_id(&user_id)
        .select_only()
        .column(user::Column::IsDisabled)
        .lock_shared()
        .into_tuple::<Option<bool>>()
        .one(&txn)
        .await?;
    if account.is_none_or(|disabled| disabled.unwrap_or_default()) {
        bail!("Account disabled or unavailable");
    }
    let (access_link_id, expiry_duration) = match source {
        SessionSource::Login => (None, None),
        SessionSource::ExistingSession(id) => {
            let key = ApplicationCacheKey::UserSession(id);
            let session = cache_service::valid_cache_query(ss, &[key])
                .select_only()
                .columns([
                    application_cache::Column::Value,
                    application_cache::Column::ExpiresAt,
                ])
                .lock_shared()
                .into_tuple::<(ApplicationCacheValue, DateTime<Utc>)>()
                .one(&txn)
                .await?;
            let Some((ApplicationCacheValue::UserSession(session), expires_at)) = session else {
                bail!(BackendError::SessionExpired.to_string());
            };
            if session.user_id != user_id || expires_at <= Utc::now() {
                bail!(BackendError::SessionExpired.to_string());
            }
            if let Some(link_id) = session.access_link_id {
                lock_active_link(&txn, &user_id, &link_id).await?;
            }
            (None, None)
        }
        SessionSource::AccessLink(id) => {
            let duration = lock_active_link(&txn, &user_id, &id).await?;
            (Some(id), duration)
        }
    };
    let session_id = generate_session_id(None);
    let cache_key = ApplicationCacheKey::UserSession(session_id.to_owned());
    let cache_value = ApplicationCacheValue::UserSession(UserSessionValue {
        user_id,
        access_link_id,
    });
    cache_service::set_key_with_connection(ss, &txn, cache_key, cache_value, expiry_duration)
        .await?;
    txn.commit().await?;
    Ok(session_id)
}

pub async fn validate_session(
    ss: &Arc<SupportingService>,
    session_id: &str,
) -> Result<Option<UserSessionValue>> {
    let cache_key = ApplicationCacheKey::UserSession(session_id.to_owned());
    let value = cache_service::valid_cache_query(ss, &[cache_key])
        .select_only()
        .column(application_cache::Column::Value)
        .filter(Expr::cust(
            r#"EXISTS (SELECT 1 FROM "user" WHERE id = application_cache.value -> 'UserSession' ->> 'user_id' AND is_disabled IS NOT TRUE)"#,
        ))
        .into_tuple::<ApplicationCacheValue>()
        .one(&ss.db)
        .await?;
    Ok(match value {
        Some(ApplicationCacheValue::UserSession(session)) => Some(session),
        _ => None,
    })
}

pub async fn invalidate_session(ss: &Arc<SupportingService>, session_id: &str) -> Result<()> {
    let cache_key = ApplicationCacheKey::UserSession(session_id.to_owned());
    cache_service::expire_key(ss, ExpireCacheKeyInput::ByKey(Box::new(cache_key))).await?;
    Ok(())
}
