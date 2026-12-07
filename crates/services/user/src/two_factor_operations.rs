use std::{sync::Arc, time::Duration};

use anyhow::{Result, bail};
use chrono::Utc;
use common_models::UserLevelCacheKey;
use common_utils::{TWO_FACTOR_BACKUP_CODES_COUNT, generate_session_id};
use database_models::prelude::User;
use database_utils::user_by_id;
use dependent_models::{
    ApplicationCacheKey, ApplicationCacheValue, EmptyCacheValue, ExpireCacheKeyInput,
    UserTwoFactorLoginChallengeValue, UserTwoFactorSetupCacheValue,
};
use media_models::{
    ApiKeyResponse, UserTwoFactorBackupCodesResponse, UserTwoFactorInitiateResponse,
    UserTwoFactorSetupInput, UserTwoFactorVerifyInput, UserTwoFactorVerifyMethod,
    VerifyTwoFactorError, VerifyTwoFactorErrorVariant, VerifyTwoFactorResult,
};
use sea_orm::{
    ActiveModelTrait, ActiveValue, EntityTrait, IntoActiveModel, ModelTrait, QuerySelect,
    TransactionTrait,
};
use supporting_service::SupportingService;
use user_models::UserTwoFactorInformation;

use crate::{
    authentication_operations::generate_auth_token,
    two_factor_codes::{
        decrypt_totp_secret, encrypt_totp_secret, find_unused_backup_code,
        generate_hashed_backup_codes, generate_totp_secret, verify_totp_code,
        verify_with_minimum_time,
    },
};

const TOTP_VERIFICATION_MIN_MS: u64 = 500;
const SETUP_VERIFICATION_MIN_MS: u64 = 300;
const BACKUP_CODE_VERIFICATION_MIN_MS: u64 = 1200;
const MAX_FAILED_ATTEMPTS_PER_CHALLENGE: u8 = 5;

fn verify_two_factor_error(error: VerifyTwoFactorErrorVariant) -> VerifyTwoFactorResult {
    VerifyTwoFactorResult::Error(VerifyTwoFactorError { error })
}

pub(crate) async fn issue_two_factor_login_challenge(
    ss: &Arc<SupportingService>,
    user_id: &str,
) -> Result<String> {
    let challenge_token = generate_session_id(None);
    let cache_key = ApplicationCacheKey::UserTwoFactorLoginChallenge(challenge_token.clone());
    let cache_value =
        ApplicationCacheValue::UserTwoFactorLoginChallenge(UserTwoFactorLoginChallengeValue {
            failed_attempts: 0,
            user_id: user_id.to_owned(),
        });
    cache_service::set_key(ss, cache_key, cache_value).await?;
    Ok(challenge_token)
}

pub async fn verify_two_factor(
    ss: &Arc<SupportingService>,
    input: UserTwoFactorVerifyInput,
) -> Result<VerifyTwoFactorResult> {
    let challenge_key =
        ApplicationCacheKey::UserTwoFactorLoginChallenge(input.challenge_token.clone());
    let Some((_, challenge)) =
        cache_service::get_value::<UserTwoFactorLoginChallengeValue>(ss, challenge_key.clone())
            .await
    else {
        return Ok(verify_two_factor_error(
            VerifyTwoFactorErrorVariant::SessionExpired,
        ));
    };

    let rate_limit_key = ApplicationCacheKey::UserTwoFactorRateLimit(UserLevelCacheKey {
        input: (),
        user_id: challenge.user_id.clone(),
    });

    if cache_service::get_value::<EmptyCacheValue>(ss, rate_limit_key.clone())
        .await
        .is_some()
    {
        return Ok(verify_two_factor_error(
            VerifyTwoFactorErrorVariant::RateLimited,
        ));
    }

    cache_service::set_key(
        ss,
        rate_limit_key,
        ApplicationCacheValue::UserTwoFactorRateLimit(EmptyCacheValue { _empty: () }),
    )
    .await?;

    let txn = ss.db.begin().await?;
    let Some(user) = User::find_by_id(&challenge.user_id)
        .lock_exclusive()
        .one(&txn)
        .await?
    else {
        return Ok(verify_two_factor_error(
            VerifyTwoFactorErrorVariant::SessionExpired,
        ));
    };
    let Some((challenge_cache, locked_challenge)) = cache_service::get_value_for_update::<
        UserTwoFactorLoginChallengeValue,
        _,
    >(&txn, &challenge_key)
    .await?
    else {
        return Ok(verify_two_factor_error(
            VerifyTwoFactorErrorVariant::SessionExpired,
        ));
    };
    if locked_challenge.user_id != user.id {
        return Ok(verify_two_factor_error(
            VerifyTwoFactorErrorVariant::SessionExpired,
        ));
    }

    if user.is_disabled.unwrap_or_default() {
        challenge_cache.delete(&txn).await?;
        txn.commit().await?;
        return Ok(verify_two_factor_error(
            VerifyTwoFactorErrorVariant::AccountDisabled,
        ));
    }

    let Some(mut two_factor_info) = user.two_factor_information.clone() else {
        challenge_cache.delete(&txn).await?;
        txn.commit().await?;
        return Ok(verify_two_factor_error(
            VerifyTwoFactorErrorVariant::SessionExpired,
        ));
    };

    let is_backup_code = matches!(input.method, UserTwoFactorVerifyMethod::BackupCode);
    let min_duration = if is_backup_code {
        Duration::from_millis(BACKUP_CODE_VERIFICATION_MIN_MS)
    } else {
        Duration::from_millis(TOTP_VERIFICATION_MIN_MS)
    };

    let is_code_accepted = verify_with_minimum_time(min_duration, || -> Result<bool> {
        if is_backup_code {
            let Some(index) = find_unused_backup_code(&two_factor_info, &input.code) else {
                return Ok(false);
            };
            two_factor_info.backup_codes[index].used_at = Some(Utc::now());
            return Ok(true);
        }
        let decrypted_secret = decrypt_totp_secret(
            &two_factor_info.secret,
            &ss.config.server.admin_access_token,
        )?;
        let Some(step) = verify_totp_code(&input.code, &decrypted_secret) else {
            return Ok(false);
        };
        if two_factor_info
            .last_used_totp_step
            .is_some_and(|last_used_step| step <= last_used_step)
        {
            return Ok(false);
        }
        two_factor_info.last_used_totp_step = Some(step);
        Ok(true)
    })
    .await?;

    if !is_code_accepted {
        let failed_attempts = locked_challenge.failed_attempts.saturating_add(1);
        if failed_attempts >= MAX_FAILED_ATTEMPTS_PER_CHALLENGE {
            challenge_cache.delete(&txn).await?;
        } else {
            let updated_challenge = ApplicationCacheValue::UserTwoFactorLoginChallenge(
                UserTwoFactorLoginChallengeValue {
                    failed_attempts,
                    ..locked_challenge
                },
            );
            cache_service::replace_value_for_update(&txn, challenge_cache, updated_challenge)
                .await?;
        }
        txn.commit().await?;
        return Ok(verify_two_factor_error(
            VerifyTwoFactorErrorVariant::Invalid,
        ));
    }

    challenge_cache.delete(&txn).await?;
    let mut user = user.into_active_model();
    user.last_login_on = ActiveValue::Set(Some(Utc::now()));
    user.two_factor_information = ActiveValue::Set(Some(two_factor_info));
    user.update(&txn).await?;
    txn.commit().await?;

    let session_id = generate_auth_token(ss, challenge.user_id).await?;

    Ok(VerifyTwoFactorResult::Ok(ApiKeyResponse {
        api_key: session_id,
    }))
}

pub async fn initiate_two_factor_setup(
    ss: &Arc<SupportingService>,
    user_id: String,
) -> Result<UserTwoFactorInitiateResponse> {
    let user = user_by_id(&user_id, ss).await?;

    if user.two_factor_information.is_some() {
        bail!("Two-factor authentication is already enabled");
    }

    let secret = generate_totp_secret();
    let qr_code_url = format!(
        "otpauth://totp/Ryot:{}?secret={}&issuer=Ryot",
        user.name, secret
    );

    let cache_key = ApplicationCacheKey::UserTwoFactorSetup(UserLevelCacheKey {
        input: (),
        user_id: user_id.clone(),
    });
    let cache_value = ApplicationCacheValue::UserTwoFactorSetup(UserTwoFactorSetupCacheValue {
        secret: encrypt_totp_secret(&secret, &ss.config.server.admin_access_token)?,
    });
    cache_service::set_key(ss, cache_key, cache_value).await?;

    Ok(UserTwoFactorInitiateResponse {
        secret,
        qr_code_url,
    })
}

pub async fn complete_two_factor_setup(
    ss: &Arc<SupportingService>,
    user_id: String,
    input: UserTwoFactorSetupInput,
) -> Result<UserTwoFactorBackupCodesResponse> {
    let cache_key = ApplicationCacheKey::UserTwoFactorSetup(UserLevelCacheKey {
        input: (),
        user_id: user_id.clone(),
    });

    let Some((cache_id, setup_data)) =
        cache_service::get_value::<UserTwoFactorSetupCacheValue>(ss, cache_key.clone()).await
    else {
        bail!("Two-factor setup not initiated or expired");
    };

    let decrypted_secret =
        decrypt_totp_secret(&setup_data.secret, &ss.config.server.admin_access_token)?;

    let verified_step =
        verify_with_minimum_time(Duration::from_millis(SETUP_VERIFICATION_MIN_MS), || {
            verify_totp_code(&input.totp_code, &decrypted_secret)
        })
        .await;

    let Some(verified_step) = verified_step else {
        bail!("Invalid TOTP code");
    };

    let (backup_codes, hashed_backup_codes) =
        generate_hashed_backup_codes(TWO_FACTOR_BACKUP_CODES_COUNT);

    let user = user_by_id(&user_id, ss).await?;
    let completed_information = UserTwoFactorInformation {
        secret: setup_data.secret,
        backup_codes: hashed_backup_codes,
        last_used_totp_step: Some(verified_step),
    };

    let mut user_active = user.into_active_model();
    user_active.two_factor_information = ActiveValue::Set(Some(completed_information));
    user_active.update(&ss.db).await?;

    cache_service::expire_key(ss, ExpireCacheKeyInput::ById(cache_id)).await?;

    Ok(UserTwoFactorBackupCodesResponse { backup_codes })
}

pub async fn disable_two_factor(ss: &Arc<SupportingService>, user_id: String) -> Result<bool> {
    let user = user_by_id(&user_id, ss).await?;

    if user.two_factor_information.is_none() {
        bail!("Two-factor authentication is not enabled");
    }

    let mut user_active = user.into_active_model();
    user_active.two_factor_information = ActiveValue::Set(None);
    user_active.update(&ss.db).await?;

    Ok(true)
}

pub async fn regenerate_two_factor_backup_codes(
    ss: &Arc<SupportingService>,
    user_id: String,
) -> Result<UserTwoFactorBackupCodesResponse> {
    let (backup_codes, hashed_backup_codes) =
        generate_hashed_backup_codes(TWO_FACTOR_BACKUP_CODES_COUNT);

    let txn = ss.db.begin().await?;
    let Some(user) = User::find_by_id(&user_id)
        .lock_exclusive()
        .one(&txn)
        .await?
    else {
        bail!("User not found");
    };

    let Some(mut two_factor_info) = user.two_factor_information.clone() else {
        bail!("Two-factor authentication is not enabled");
    };
    two_factor_info.backup_codes = hashed_backup_codes;

    let mut user_active = user.into_active_model();
    user_active.two_factor_information = ActiveValue::Set(Some(two_factor_info));
    user_active.update(&txn).await?;
    txn.commit().await?;

    Ok(UserTwoFactorBackupCodesResponse { backup_codes })
}
