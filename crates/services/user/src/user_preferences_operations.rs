use std::sync::Arc;

use anyhow::{Result, ensure};
use database_utils::user_by_id;
use sea_orm::{ActiveModelTrait, ActiveValue, IntoActiveModel};
use supporting_service::SupportingService;
use user_models::UserPreferences;

pub async fn update_user_preference(
    ss: &Arc<SupportingService>,
    user_id: &String,
    mut input: UserPreferences,
) -> Result<bool> {
    if let Some(country) = &mut input.general.watch_provider_country {
        let code = country.trim().to_ascii_uppercase();
        ensure!(
            rust_iso3166::from_alpha2(&code).is_some(),
            "Watch On country must be a valid ISO 3166-1 alpha-2 code"
        );
        *country = code;
    }

    let user_model = user_by_id(user_id, ss).await?;

    let mut user_model = user_model.into_active_model();
    user_model.preferences = ActiveValue::Set(input);
    user_model.update(&ss.db).await?;

    Ok(true)
}
