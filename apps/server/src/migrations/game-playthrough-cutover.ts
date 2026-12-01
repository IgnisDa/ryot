import { DatabaseSession } from "@ryot-app/kernel-backend/platform/db/session";
import {
	canonicalGamePlatform,
	knownGamePlatform,
} from "@ryot-app/media-plugin/shared/game-platforms";
import { PLUGIN_PACKAGE_ID } from "@ryot-app/media-plugin/shared/plugin-identity";
import {
	consumedOnSettingKeys,
	platformSettingKeys,
	REMEMBERED_LIST_LIMIT,
	uniqueIgnoringCase,
} from "@ryot-app/media-plugin/shared/remembered-lists";
import { sql } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";

import { bulkTransactionSettingsSql } from "./bulk-load";

const phase = "video game sources -> platforms";
const BATCH_SIZE = 500;
const storesKey = consumedOnSettingKeys["video-game"];
const platformsKey = platformSettingKeys["video-game"];

const decodeEvents = Schema.decodeUnknownEffect(
	Schema.Array(Schema.Struct({ id: Schema.String, consumedOn: Schema.Array(Schema.String) })),
);

const decodeSettings = Schema.decodeUnknownEffect(
	Schema.Array(Schema.Struct({ id: Schema.String, stores: Schema.Array(Schema.String) })),
);

const decodeReleases = Schema.decodeUnknownEffect(
	Schema.Array(
		Schema.Struct({
			id: Schema.String,
			releases: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
		}),
	),
);

const splitSources = (sources: readonly string[]) => ({
	platforms: sources.flatMap((source) => knownGamePlatform(source) ?? []),
	stores: sources.filter((source) => knownGamePlatform(source) === undefined),
});

const canonicalRelease = (release: Readonly<Record<string, unknown>>) => {
	const name = typeof release["name"] === "string" ? canonicalGamePlatform(release["name"]) : null;
	return name === null ? release : { ...release, name };
};

const batches = (rows: readonly unknown[]) =>
	Array.from({ length: Math.ceil(rows.length / BATCH_SIZE) }, (_, index) =>
		JSON.stringify(rows.slice(index * BATCH_SIZE, (index + 1) * BATCH_SIZE)),
	);

/**
 * Splits the hardware games recorded as a source into their platform, once. A source and the
 * automatic completion the fold copied from it split alike without a new revision, so the fold still
 * recognizes the completion as its own; the revision install has queued the rebuild that follows.
 */
export const GamePlaythroughCutoverLive = Layer.effectDiscard(
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.transaction(
			Effect.gen(function* () {
				const completed = yield* session.run((db) =>
					db.execute(
						sql`SELECT 1 AS present FROM "migration_report" WHERE phase = ${phase} LIMIT 1`,
						"objects",
					),
				);
				if (completed.length > 0) {
					return;
				}

				yield* session.run((db) => db.execute(sql.raw(bulkTransactionSettingsSql)));
				// Few events belong to games, and per-event entity probes would read most of the table.
				yield* session.run((db) =>
					db.execute(sql`SELECT set_config('enable_nestloop', 'off', true)`),
				);
				const events = yield* session
					.run((db) =>
						db.execute(
							sql`
					SELECT event.id, event.properties -> 'consumedOn' AS "consumedOn"
					FROM "event" event
					JOIN "entity" entity ON entity.id = event.entity_id
						AND entity.entity_schema_plugin_id = event.event_schema_plugin_id
					WHERE event.event_schema_plugin_id = (
							SELECT owner.id FROM "plugin" owner
							WHERE owner.package_id = ${PLUGIN_PACKAGE_ID} AND owner.owner_user_id IS NULL
						)
						AND entity.entity_schema_slug = 'video-game'
						AND event.event_schema_slug IN ('progress', 'complete', 'dropped', 'on_hold')
						AND jsonb_typeof(event.properties -> 'consumedOn') = 'array'
						AND NOT event.properties ? 'platform'
				`,
							"objects",
						),
					)
					.pipe(Effect.flatMap(decodeEvents));
				yield* session.run((db) =>
					db.execute(sql`SELECT set_config('enable_nestloop', 'on', true)`),
				);
				const eventPatches = events.flatMap(({ id, consumedOn }) => {
					const { stores, platforms } = splitSources(consumedOn);
					return platforms.length === 1 ? [{ id, stores, platform: platforms[0] }] : [];
				});
				for (const batch of batches(eventPatches)) {
					yield* session.run((db) =>
						db.execute(sql`
					UPDATE "event" event
					SET properties = (event.properties - 'consumedOn')
						|| jsonb_build_object('platform', patch.platform)
						|| CASE WHEN patch.stores = '[]'::jsonb THEN '{}'::jsonb
							ELSE jsonb_build_object('consumedOn', patch.stores) END
					FROM jsonb_to_recordset(${batch}::jsonb)
						AS patch(id text, platform text, stores jsonb)
					WHERE event.id = patch.id
				`),
					);
				}

				const settings = yield* session
					.run((db) =>
						db.execute(
							sql`
					SELECT installation.id, installation.user_settings -> ${storesKey}::text AS stores
					FROM "plugin_installation" installation
					JOIN "plugin" owner ON owner.id = installation.plugin_id
					WHERE owner.package_id = ${PLUGIN_PACKAGE_ID} AND owner.owner_user_id IS NULL
						AND jsonb_typeof(installation.user_settings -> ${storesKey}::text) = 'array'
				`,
							"objects",
						),
					)
					.pipe(Effect.flatMap(decodeSettings));
				const settingsPatches = settings.flatMap(({ id, stores: sources }) => {
					const { stores, platforms } = splitSources(sources);
					return platforms.length === 0
						? []
						: [
								{
									id,
									stores,
									platforms: uniqueIgnoringCase(platforms).slice(0, REMEMBERED_LIST_LIMIT),
								},
							];
				});
				for (const batch of batches(settingsPatches)) {
					yield* session.run((db) =>
						db.execute(sql`
					UPDATE "plugin_installation" installation
					SET user_settings = (installation.user_settings - ${storesKey}::text)
						|| jsonb_build_object(${platformsKey}::text, patch.platforms)
						|| CASE WHEN patch.stores = '[]'::jsonb THEN '{}'::jsonb
							ELSE jsonb_build_object(${storesKey}::text, patch.stores) END
					FROM jsonb_to_recordset(${batch}::jsonb)
						AS patch(id text, stores jsonb, platforms jsonb)
					WHERE installation.id = patch.id
				`),
					);
				}

				const releases = yield* session
					.run((db) =>
						db.execute(
							sql`
					SELECT entity.id, entity.properties -> 'platformReleases' AS releases
					FROM "entity" entity
					JOIN "plugin" owner ON owner.id = entity.entity_schema_plugin_id
					WHERE owner.package_id = ${PLUGIN_PACKAGE_ID} AND owner.owner_user_id IS NULL
						AND entity.entity_schema_slug = 'video-game' AND entity.provider_id IS NOT NULL
						AND jsonb_typeof(entity.properties -> 'platformReleases') = 'array'
				`,
							"objects",
						),
					)
					.pipe(Effect.flatMap(decodeReleases));
				const releasePatches = releases.flatMap(({ id, releases: current }) => {
					const canonical = current.map(canonicalRelease);
					return canonical.some((release, index) => release["name"] !== current[index]?.["name"])
						? [{ id, releases: canonical }]
						: [];
				});
				for (const batch of batches(releasePatches)) {
					yield* session.run((db) =>
						db.execute(sql`
					UPDATE "entity" entity
					SET properties = jsonb_set(entity.properties, '{platformReleases}', patch.releases)
					FROM jsonb_to_recordset(${batch}::jsonb) AS patch(id text, releases jsonb)
					WHERE entity.id = patch.id
				`),
					);
				}

				yield* session.run((db) =>
					db.execute(sql`
					UPDATE "entity" entity
					SET properties = jsonb_set(entity.properties, '{timeToBeat}',
						(entity.properties -> 'timeToBeat') - ARRAY['hastily', 'normally', 'completely']
							|| jsonb_strip_nulls(jsonb_build_object(
								'mainStory', entity.properties #> '{timeToBeat,hastily}',
								'mainAndExtras', entity.properties #> '{timeToBeat,normally}',
								'completionist', entity.properties #> '{timeToBeat,completely}'
							)))
					FROM "plugin" owner
					WHERE owner.id = entity.entity_schema_plugin_id
						AND owner.package_id = ${PLUGIN_PACKAGE_ID} AND owner.owner_user_id IS NULL
						AND entity.entity_schema_slug = 'video-game'
						AND jsonb_typeof(entity.properties -> 'timeToBeat') = 'object'
						AND entity.properties -> 'timeToBeat' ?| ARRAY['hastily', 'normally', 'completely']
				`),
				);

				yield* session.run((db) =>
					db.execute(sql`
					INSERT INTO "migration_report" (phase, level, message, count)
					VALUES (${phase}, 'info', 'video game records moved to a platform', ${eventPatches.length})
				`),
				);
			}),
		);
	}),
);
