use sea_orm_migration::prelude::*;

use super::m20230502_create_genre::GENRE_NAME_UNIQUE_INDEX;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        let db = manager.get_connection();

        db.execute_unprepared(&format!(
            r#"
INSERT INTO "metadata_to_genre" ("metadata_id", "genre_id")
SELECT "mtg"."metadata_id", "keep"."id"
FROM "metadata_to_genre" "mtg"
JOIN "genre" "dup" ON "dup"."id" = "mtg"."genre_id"
JOIN "genre" "keep" ON "keep"."name" = "dup"."name" AND "keep"."id" < "dup"."id"
ON CONFLICT DO NOTHING;

DELETE FROM "genre" "dup"
USING "genre" "keep"
WHERE "keep"."name" = "dup"."name" AND "keep"."id" < "dup"."id";

CREATE UNIQUE INDEX IF NOT EXISTS "{GENRE_NAME_UNIQUE_INDEX}" ON "genre" ("name");
            "#
        ))
        .await?;

        Ok(())
    }

    async fn down(&self, _manager: &SchemaManager) -> Result<(), DbErr> {
        Ok(())
    }
}
