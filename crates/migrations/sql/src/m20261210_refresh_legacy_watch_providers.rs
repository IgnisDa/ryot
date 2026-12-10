use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .get_connection()
            .execute_unprepared(
                r#"
WITH stale_metadata AS (
    UPDATE metadata
    SET is_partial = TRUE
    WHERE jsonb_typeof(watch_providers) = 'array'
      AND watch_providers @? '$[*] ? (!exists(@.flatrate_countries) || !exists(@.rent_countries) || !exists(@.buy_countries))'
    RETURNING id
)
UPDATE application_cache AS cache
SET expires_at = NOW()
FROM stale_metadata
WHERE cache.key = '{"MetadataDetails":' || to_json(stale_metadata.id)::text || '}'
  AND cache.expires_at > NOW();
                "#,
            )
            .await?;

        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        Ok(())
    }
}
