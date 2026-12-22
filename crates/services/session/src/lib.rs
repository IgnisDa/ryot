use std::sync::Arc;

use anyhow::{Result, bail};
use chrono::Duration;
use common_utils::generate_session_id;
use database_models::{application_cache, prelude::User, user};
use dependent_models::{
    ApplicationCacheKey, ApplicationCacheValue, ExpireCacheKeyInput, UserSessionValue,
};
use sea_orm::{EntityTrait, QueryFilter, QuerySelect, TransactionTrait, sea_query::Expr};
use supporting_service::SupportingService;

pub async fn create_session(
    ss: &Arc<SupportingService>,
    user_id: String,
    access_link_id: Option<String>,
    expiry_duration: Option<Duration>,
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
