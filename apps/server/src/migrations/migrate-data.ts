import { PluginId, UserId } from "@ryot-io/contract/schema/brands";
import { formatPropertyIssues } from "@ryot-io/contract/schema/property-validation";
import { parsePropertyValuesSafe } from "@ryot-io/contract/schema/property-values";
import { TimeZone } from "@ryot-io/contract/schema/time-zone";
import { UserBootstrap } from "@ryot-io/kernel-backend/modules/accounts/provisioning/bootstrap";
import { FoldMarks } from "@ryot-io/kernel-backend/modules/derived-values/marks";
import { IntegrationsRepository } from "@ryot-io/kernel-backend/modules/integrations/repository";
import { makeAccountAdmission } from "@ryot-io/kernel-backend/modules/mutations/account-admission";
import { AppConfig } from "@ryot-io/kernel-backend/platform/config/service";
import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import { Clock, Effect, Schema } from "effect";

import { analyzeLegacyTablesSql, deferBulkLoadSql, withBulkConnection } from "./bulk-load";
import {
	buildCollectionEntityMigrationSql,
	buildCollectionToEntityRelationshipMigrationSql,
	buildMonitoringCollectionMigrationSql,
	buildOwnedCollectionOwnershipMigrationSql,
	buildWatchlistBacklogMigrationSql,
	requireValidMigratedCollections,
} from "./collection-mapping";
import { buildLegacyCustomMediaCopySql } from "./custom-media-copy-sql";
import {
	createLegacyDescriptionInputsSql,
	dropLegacyDescriptionInputsSql,
	normalizeLegacyDescriptions,
} from "./description-normalization";
import { buildLegacyEpisodicSubEntityMigrationSql } from "./episodic-sub-entity-mapping";
import {
	buildExerciseMigrationSql,
	exerciseEntityTargets,
	getInvalidExerciseGithubOwnership,
	getUnsupportedExerciseLots,
	getUnsupportedExerciseSources,
} from "./exercise-mapping";
import { buildExerciseTaxonomyMigrationSql } from "./exercise-taxonomy-mapping";
import { buildHistoricalAutomationCheckSql } from "./historical-automation-check";
import { buildHistoricalEnrichmentCheckSql } from "./historical-enrichment-check";
import { migrateLegacyIntegrations, readLegacyIntegrationSettings } from "./integration-mapping";
import {
	migrateIntegrationProgressCache,
	readLegacyIntegrationProgressCache,
} from "./integration-progress-cache-mapping";
import { buildLegacyS3AssetReportSql, migrateLegacyS3Assets } from "./legacy-asset-migration";
import { migrateLegacyMediaGenres } from "./media-genre-mapping";
import { builtinMediaEntitySchemaSlugs } from "./media-schema-slugs";
import {
	buildMetadataGroupEntityMigrationSql,
	buildMetadataGroupRelationshipMigrationSql,
	getUnsupportedMetadataGroupSources,
	metadataGroupEntityTargets,
	metadataGroupRelationshipTargets,
} from "./metadata-group-mapping";
import {
	buildMetadataMigrationSql,
	buildMetadataToMetadataRelationshipMigrationSql,
	buildPopulatedMetadataIdsSql,
	getUnsupportedMetadataSources,
} from "./metadata-mapping";
import { metadataMigrationTargets } from "./metadata-mapping-targets";
import {
	buildLegacyPackageResolution,
	buildUniqueLotEntitySchemaSlugMap,
	requireEventSchema,
	requireInstallation,
	requireMapped,
	requireSchema,
	resolveEntityMigrationTargets,
	resolveRelationshipMigrationTargets,
} from "./migration-resolution";
import { buildNotificationPlatformMigrationSql } from "./notification-platform-mapping";
import { migrateLegacyOriginalLanguages } from "./original-language-mapping";
import { buildLegacyPersonDuplicateMergeSql } from "./person-duplicate-merge-sql";
import {
	buildCompanyEntityMigrationSql,
	buildCompanyRelationshipMigrationSql,
	buildGroupPersonRelationshipMigrationSql,
	buildPersonEntityMigrationSql,
	buildPersonRelationshipMigrationSql,
	companyEntityTargets,
	getUnsupportedPersonSources,
	personEntityTargets,
} from "./person-mapping";
import { buildReminderMigrationSql } from "./reminder-mapping";
import { buildReviewConsumptionMigrationSql } from "./review-consumption-mapping";
import { buildReviewMigrationSql } from "./review-mapping";
import {
	buildLegacySavedViewStateMigrationSql,
	legacySavedViewTargets,
} from "./saved-view-mapping";
import { buildSeenMigrationSql } from "./seen-mapping";
import {
	buildReferencedGlobalEntityIdsSql,
	getLatestReportSequence,
	legacyBootstrapGate,
	logReportRows,
	withReservedConnection,
} from "./shared";
import {
	buildLegacyUserAuthMigrationSql,
	buildLegacyUserLibraryMigrationSql,
} from "./user-auth-mapping";
import { buildMeasurementMigrationSql } from "./user-measurement-mapping";
import { migrateLegacyUserSettings } from "./user-settings-mapping";
import { buildUserToEntityInLibraryMigrationSql } from "./user-to-entity-mapping";
import {
	buildWorkoutCompletedEventMigrationSql,
	buildWorkoutMigrationSql,
	buildWorkoutRepeatedFromRelationshipMigrationSql,
	buildWorkoutSetEventMigrationSql,
	buildWorkoutTemplateMigrationSql,
	buildWorkoutToTemplateRelationshipMigrationSql,
} from "./workout-mapping";
import { migrateWorkoutRecords } from "./workout-records";
import { buildWorkoutTaxonomyMigrationSql } from "./workout-taxonomy-mapping";
import { migrateYoutubeMusicCache } from "./youtube-music-cache-mapping";

const abortSampleLimit = 20;

const formatAbortSample = (labels: ReadonlyArray<string>) => {
	const shown = labels.slice(0, abortSampleLimit);
	const suffix = labels.length > shown.length ? ` (${shown.length} of ${labels.length} shown)` : "";
	return `${shown.join(", ")}${suffix}`;
};

const abortOnUnsupported = (input: {
	phase: string;
	remedy: string;
	subject: string;
	labels: ReadonlyArray<string>;
}) =>
	input.labels.length === 0
		? Effect.void
		: Effect.die(
				new Error(
					`${input.phase}: ${input.labels.length} legacy ${input.subject}(s) are not available in this build, so the data using them would be silently dropped: ${formatAbortSample(input.labels)}. ${input.remedy}`,
				),
			);

export const migrateLegacyTables = Effect.gen(function* () {
	const gate = yield* legacyBootstrapGate;
	const startedAtMs = yield* Clock.currentTimeMillis;
	if (!gate) {
		return yield* Effect.void;
	}

	const config = yield* AppConfig;
	const reportingTimeZone = yield* Schema.decodeEffect(TimeZone)(config.timezone).pipe(
		Effect.mapError(
			() =>
				new Error(
					"old_user -> user: TZ is not a valid IANA reporting time zone. Set TZ to the V1 deployment's time zone, then start the server again.",
				),
		),
		Effect.orDie,
	);

	let reportSequence = yield* withReservedConnection(getLatestReportSequence);
	const migratedUserRows = yield* withReservedConnection((connection) =>
		Effect.gen(function* () {
			yield* connection.executeRaw(buildLegacyUserAuthMigrationSql(reportingTimeZone), []);
			const rows: ReadonlyArray<unknown> = yield* connection.execute(
				`SELECT "id" FROM "old_user" ORDER BY "created_on", "id"`,
				[],
				undefined,
			);
			return yield* Effect.orDie(
				Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })))(rows),
			);
		}),
	);
	const userIds = migratedUserRows.map(({ id }) => id);
	const resolution = yield* buildLegacyPackageResolution(userIds);
	const mediaPluginId = resolution.mediaPluginId;
	const fitnessPluginId = resolution.fitnessPluginId;
	const entitySchema = (pluginId: null | string, slug: string) =>
		requireSchema(resolution.entitySchemas, pluginId, slug, "entity schema");
	const relationshipSchema = (pluginId: null | string, slug: string) =>
		requireSchema(resolution.relationshipSchemas, pluginId, slug, "relationship schema");
	const metadataEntitySchemaSlugByLot = buildUniqueLotEntitySchemaSlugMap(
		metadataMigrationTargets.map(({ lot, entitySchemaSlug }) => ({ lot, entitySchemaSlug })),
	);
	const resolvedMetadataTargets = resolveEntityMigrationTargets(
		metadataMigrationTargets,
		resolution,
		mediaPluginId,
	);
	const resolvedMetadataGroupEntityTargets = resolveEntityMigrationTargets(
		metadataGroupEntityTargets,
		resolution,
		mediaPluginId,
	);
	const resolvedMetadataGroupRelationshipTargets = metadataGroupRelationshipTargets.map(
		(target) => {
			const resolved = relationshipSchema(mediaPluginId, target.relationshipSchemaSlug);
			return {
				lot: target.lot,
				relationshipSchemaSlug: resolved.slug,
				relationshipSchemaPluginId: resolved.pluginId,
			};
		},
	);
	const resolvedPersonEntityTargets = resolveEntityMigrationTargets(
		personEntityTargets,
		resolution,
		mediaPluginId,
	);
	const resolvedCompanyEntityTargets = resolveEntityMigrationTargets(
		companyEntityTargets,
		resolution,
		mediaPluginId,
	);
	const resolvedPersonRelationshipTargets = resolveRelationshipMigrationTargets({
		resolution,
		pluginId: mediaPluginId,
		sourceEntitySchemaSlug: "person",
		lotToEntitySchemaSlug: metadataEntitySchemaSlugByLot,
	});
	const resolvedCompanyRelationshipTargets = resolveRelationshipMigrationTargets({
		resolution,
		pluginId: mediaPluginId,
		sourceEntitySchemaSlug: "company",
		lotToEntitySchemaSlug: metadataEntitySchemaSlugByLot,
	});
	const resolvedGroupPersonRelationshipTargets = [
		{ lot: "music", slug: "person-to-music-group" },
		{ lot: "video_game", slug: "person-to-video-game-group" },
	].map(({ lot, slug }) => {
		const resolved = relationshipSchema(mediaPluginId, slug);
		return {
			lot,
			relationshipSchemaSlug: resolved.slug,
			relationshipSchemaPluginId: resolved.pluginId,
		};
	});
	const collectionEntitySchema = entitySchema(null, "collection");
	const backlogEntitySchemaSlugs = builtinMediaEntitySchemaSlugs.map((slug) => {
		requireEventSchema(resolution, mediaPluginId, slug, "backlog");
		return entitySchema(mediaPluginId, slug).slug;
	});
	const libraryEntitySchema = entitySchema(mediaPluginId, "media-library");
	for (const slug of ["anime", "manga"]) {
		requireEventSchema(resolution, mediaPluginId, slug, "item-complete");
	}
	const memberOfRelationshipSchema = relationshipSchema(null, "member-of");
	const inLibraryRelationshipSchema = relationshipSchema(mediaPluginId, "in-media-library");
	const fitnessLibraryEntitySchema = entitySchema(fitnessPluginId, "fitness-library");
	const inFitnessLibraryRelationshipSchema = relationshipSchema(
		fitnessPluginId,
		"in-fitness-library",
	);
	const exerciseEntitySchema = entitySchema(fitnessPluginId, "exercise");
	const exerciseTargetEntitySchema = entitySchema(fitnessPluginId, "exercise-target");
	const exerciseEquipmentEntitySchema = entitySchema(fitnessPluginId, "exercise-equipment");
	const exerciseTargetsRelationshipSchema = relationshipSchema(fitnessPluginId, "exercise-targets");
	const exerciseUsesEquipmentRelationshipSchema = relationshipSchema(
		fitnessPluginId,
		"exercise-uses-equipment",
	);
	const exerciseTargetProviderId = requireMapped(
		resolution.providers,
		fitnessPluginId,
		"exercise-target.fitness-catalog",
		"provider",
	);
	const exerciseEquipmentProviderId = requireMapped(
		resolution.providers,
		fitnessPluginId,
		"exercise-equipment.fitness-catalog",
		"provider",
	);
	for (const slug of legacySavedViewTargets.kernel) {
		requireSchema(resolution.savedViews, null, slug, "saved view");
	}
	for (const slug of legacySavedViewTargets.media) {
		requireSchema(resolution.savedViews, mediaPluginId, slug, "saved view");
	}
	for (const slug of legacySavedViewTargets.fitness) {
		requireSchema(resolution.savedViews, fitnessPluginId, slug, "saved view");
	}
	const addEntityToCollectionEventSchema = requireEventSchema(
		resolution,
		null,
		"collection",
		"add-entity-to-collection",
	);
	const measurementMetricEntitySchema = entitySchema(fitnessPluginId, "measurement-metric");
	const measurementEntryEntitySchema = entitySchema(fitnessPluginId, "measurement-entry");
	const measurementMetricPinnedRelationshipSchema = relationshipSchema(
		fitnessPluginId,
		"measurement-metric-pinned",
	);
	const measurementReadingEventSchema = requireEventSchema(
		resolution,
		fitnessPluginId,
		"measurement-metric",
		"measurement-reading",
	);
	const workoutEntitySchema = entitySchema(fitnessPluginId, "workout");
	const workoutCompletedEventSchema = requireEventSchema(
		resolution,
		fitnessPluginId,
		"workout",
		"workout-completed",
	);
	const workoutTemplateEntitySchema = entitySchema(fitnessPluginId, "workout-template");
	const workoutSetEventSchema = requireEventSchema(
		resolution,
		fitnessPluginId,
		"exercise",
		"workout-set",
	);
	const workoutExerciseEventSchema = requireEventSchema(
		resolution,
		fitnessPluginId,
		"exercise",
		"workout-exercise",
	);
	const workoutToWorkoutTemplateRelationshipSchema = relationshipSchema(
		fitnessPluginId,
		"workout-to-workout-template",
	);
	const workoutRepeatedFromRelationshipSchema = relationshipSchema(
		fitnessPluginId,
		"workout-repeated-from",
	);
	const mediaMonitoringRelationshipSchema = relationshipSchema(mediaPluginId, "media-monitoring");
	const monitorableEntitySchemaSlugs = ["company", "person", ...builtinMediaEntitySchemaSlugs].map(
		(slug) => entitySchema(mediaPluginId, slug).slug,
	);
	const libraryEligibleEntitySchemaSlugs = [
		...monitorableEntitySchemaSlugs,
		...new Set(
			metadataGroupEntityTargets.map(
				({ entitySchemaSlug }) => entitySchema(mediaPluginId, entitySchemaSlug).slug,
			),
		),
	];
	for (const slug of libraryEligibleEntitySchemaSlugs) {
		requireEventSchema(resolution, mediaPluginId, slug, "add-to-media-library");
	}
	const showSeasonEntitySchema = entitySchema(mediaPluginId, "show-season");
	const showEpisodeEntitySchema = entitySchema(mediaPluginId, "show-episode");
	const podcastEpisodeEntitySchema = entitySchema(mediaPluginId, "podcast-episode");
	const showToSeasonRelationshipSchema = relationshipSchema(mediaPluginId, "show-to-show-season");
	const seasonToEpisodeRelationshipSchema = relationshipSchema(
		mediaPluginId,
		"show-season-to-show-episode",
	);
	const podcastToEpisodeRelationshipSchema = relationshipSchema(
		mediaPluginId,
		"podcast-to-podcast-episode",
	);
	const integrationProviderSlugs = [
		"audiobookshelf",
		"komga",
		"plex_yank",
		"youtube_music",
		"kodi",
		"emby",
		"plex_sink",
		"jellyfin_sink",
		"ryot_browser_extension",
		"radarr",
		"sonarr",
		"jellyfin_push",
	] as const;
	for (const slug of integrationProviderSlugs) {
		requireMapped(resolution.integrationProviders, mediaPluginId, slug, "integration provider");
	}
	const mediaInstallations = migratedUserRows.map(({ id: userId }) => ({
		userId,
		installationId: requireInstallation(resolution, userId, mediaPluginId),
	}));
	const mediaInstallationIdsByUserId = new Map(
		mediaInstallations.map(({ userId, installationId }) => [userId, installationId]),
	);
	if (mediaInstallations.length > 0) {
		yield* migrateLegacyUserSettings({
			mediaPluginId,
			fitnessPluginId,
			mediaSettingsSchema: resolution.mediaUserSettingsSchema,
			fitnessSettingsSchema: resolution.fitnessUserSettingsSchema,
			installations: mediaInstallations.map(({ userId, installationId }) => ({
				userId,
				mediaInstallationId: installationId,
				fitnessInstallationId: requireInstallation(resolution, userId, fitnessPluginId),
			})),
		});
	}
	const integrationProgressScript = requireMapped(
		resolution.scripts,
		mediaPluginId,
		"import.write-chunks",
		"script",
	);
	const youtubeMusicScript = requireMapped(
		resolution.scripts,
		mediaPluginId,
		"integration.youtube-music",
		"script",
	);

	const unsupportedMetadataSources = yield* getUnsupportedMetadataSources;
	yield* abortOnUnsupported({
		subject: "media source",
		phase: "metadata -> entity",
		labels: unsupportedMetadataSources.map(({ lot, source }) => `${lot}|${source}`),
		remedy:
			"Use a build whose media plugin provides these sources, or delete the rows that use them in the V1 database, then start the server again.",
	});

	const unsupportedMetadataGroupSources = yield* getUnsupportedMetadataGroupSources;
	yield* abortOnUnsupported({
		subject: "media group source",
		phase: "metadata_group -> entity",
		labels: unsupportedMetadataGroupSources.map(({ lot, source }) => `${lot}|${source}`),
		remedy:
			"Use a build whose media plugin provides these sources, or delete the groups that use them in the V1 database, then start the server again.",
	});

	const unsupportedPersonSources = yield* getUnsupportedPersonSources;
	yield* abortOnUnsupported({
		phase: "person -> entity",
		subject: "person or company source",
		labels: unsupportedPersonSources.map(({ source, entity_kind }) => `${entity_kind}|${source}`),
		remedy:
			"Use a build whose media plugin provides these sources, or delete the people and companies that use them in the V1 database, then start the server again.",
	});

	const unsupportedExerciseSources = yield* getUnsupportedExerciseSources;
	yield* abortOnUnsupported({
		subject: "exercise source",
		phase: "exercise -> entity",
		labels: unsupportedExerciseSources.map(({ source }) => source),
		remedy:
			"Use a build whose fitness plugin provides these sources, or delete the exercises that use them in the V1 database, then start the server again.",
	});

	const unsupportedExerciseLots = yield* getUnsupportedExerciseLots;
	yield* abortOnUnsupported({
		subject: "exercise type",
		phase: "exercise -> entity",
		labels: unsupportedExerciseLots.map(({ lot }) => lot),
		remedy:
			"Use a build whose fitness plugin supports these types, or delete the exercises that use them in the V1 database, then start the server again.",
	});

	const invalidExerciseGithubOwnership = yield* getInvalidExerciseGithubOwnership;
	yield* invalidExerciseGithubOwnership.length > 0
		? Effect.die(
				new Error(
					`exercise -> entity: ${invalidExerciseGithubOwnership.length} catalog exercise row(s) from GitHub carry a creator user id, which only custom exercises may have, so migrating them would attribute catalog data to a user: ${formatAbortSample(invalidExerciseGithubOwnership.map(({ id }) => id))}. Clear created_by_user_id on those rows in the V1 database, then start the server again.`,
				),
			)
		: Effect.void;

	const resolvedExerciseTargets = resolveEntityMigrationTargets(
		exerciseEntityTargets,
		resolution,
		fitnessPluginId,
	);
	yield* withReservedConnection((connection) =>
		Effect.gen(function* () {
			yield* connection.executeRaw(
				buildLegacyUserLibraryMigrationSql(libraryEntitySchema, "Media Library"),
				[],
			);
			yield* connection.executeRaw(
				buildLegacyUserLibraryMigrationSql(fitnessLibraryEntitySchema, "Fitness Library"),
				[],
			);
		}),
	);
	reportSequence = yield* withReservedConnection((connection) =>
		logReportRows(connection, reportSequence),
	);

	if (migratedUserRows.length > 0) {
		yield* Effect.logInfo("legacy user bootstrap backfill started").pipe(
			Effect.annotateLogs({ userCount: migratedUserRows.length }),
		);

		const userBootstrap = yield* UserBootstrap;
		const admission = yield* makeAccountAdmission;
		for (const user of migratedUserRows) {
			const accountUserId = yield* admission.currentAccount(UserId.make(user.id));
			yield* userBootstrap.perform(user.id, accountUserId).pipe(
				Effect.tapError((error) =>
					Effect.logError("legacy user bootstrap failed", error).pipe(
						Effect.annotateLogs({ userId: user.id }),
					),
				),
				Effect.orDie,
			);
		}

		const savedViewInstallations = migratedUserRows.map(({ id: userId }) => ({
			userId,
			mediaInstallationId: requireInstallation(resolution, userId, mediaPluginId),
			fitnessInstallationId: requireInstallation(resolution, userId, fitnessPluginId),
		}));
		yield* withReservedConnection((connection) =>
			connection.executeRaw(
				buildLegacySavedViewStateMigrationSql(savedViewInstallations, {
					mediaPluginId,
					fitnessPluginId,
				}),
				[],
			),
		);

		yield* Effect.logInfo("legacy user bootstrap backfill finished").pipe(
			Effect.annotateLogs({ userCount: migratedUserRows.length }),
		);
	}
	reportSequence = yield* withReservedConnection((connection) =>
		logReportRows(connection, reportSequence),
	);

	const legacyIntegrationProgressCache = yield* withBulkConnection((connection) =>
		Effect.gen(function* () {
			yield* connection.executeRaw(analyzeLegacyTablesSql, []);
			yield* connection.executeRaw(deferBulkLoadSql, []);
			yield* connection.executeRaw(buildLegacyPersonDuplicateMergeSql(), []);
			yield* connection.executeRaw(buildLegacyCustomMediaCopySql(), []);
			yield* connection.executeRaw(createLegacyDescriptionInputsSql, []);
			yield* connection.executeRaw(buildReferencedGlobalEntityIdsSql(), []);
			yield* connection.executeRaw(buildPopulatedMetadataIdsSql(), []);
			yield* connection.executeRaw(buildMetadataMigrationSql(resolvedMetadataTargets), []);
			yield* migrateLegacyMediaGenres(connection, {
				pluginId: mediaPluginId,
				genreSchema: entitySchema(mediaPluginId, "genre"),
				providerId: requireMapped(
					resolution.providers,
					mediaPluginId,
					"genre.media-catalog",
					"provider",
				),
				relationships: builtinMediaEntitySchemaSlugs.map((slug) =>
					relationshipSchema(mediaPluginId, `${slug}-to-genre`),
				),
			});
			reportSequence = yield* logReportRows(connection, reportSequence);
			yield* connection.executeRaw(
				buildLegacyEpisodicSubEntityMigrationSql({
					showSeasonEntitySchema,
					showEpisodeEntitySchema,
					podcastEpisodeEntitySchema,
					showToSeasonRelationshipSchema,
					seasonToEpisodeRelationshipSchema,
					podcastToEpisodeRelationshipSchema,
				}),
				[],
			);
			reportSequence = yield* logReportRows(connection, reportSequence);
			yield* connection.executeRaw(
				buildMetadataGroupEntityMigrationSql(resolvedMetadataGroupEntityTargets),
				[],
			);
			yield* connection.executeRaw(
				buildMetadataGroupRelationshipMigrationSql(resolvedMetadataGroupRelationshipTargets),
				[],
			);
			yield* connection.executeRaw(buildPersonEntityMigrationSql(resolvedPersonEntityTargets), []);
			yield* connection.executeRaw(
				buildCompanyEntityMigrationSql(resolvedCompanyEntityTargets),
				[],
			);
			yield* connection.executeRaw(buildCollectionEntityMigrationSql(collectionEntitySchema), []);
			yield* requireValidMigratedCollections(connection);
			yield* connection.executeRaw(buildExerciseMigrationSql(resolvedExerciseTargets), []);
			yield* connection.executeRaw(
				buildExerciseTaxonomyMigrationSql({
					fitnessPluginId,
					exerciseEntitySchema,
					exerciseTargets: resolvedExerciseTargets,
					targetProviderId: exerciseTargetProviderId,
					targetEntitySchema: exerciseTargetEntitySchema,
					equipmentProviderId: exerciseEquipmentProviderId,
					equipmentEntitySchema: exerciseEquipmentEntitySchema,
					targetRelationshipSchema: exerciseTargetsRelationshipSchema,
					equipmentRelationshipSchema: exerciseUsesEquipmentRelationshipSchema,
				}),
				[],
			);
			yield* connection.executeRaw(
				buildMeasurementMigrationSql({
					entryEntitySchema: measurementEntryEntitySchema,
					libraryEntitySchema: fitnessLibraryEntitySchema,
					metricEntitySchema: measurementMetricEntitySchema,
					readingEventSchema: measurementReadingEventSchema,
					pinRelationshipSchema: measurementMetricPinnedRelationshipSchema,
				}),
				[],
			);
			yield* connection.executeRaw(
				buildWorkoutTemplateMigrationSql(workoutTemplateEntitySchema),
				[],
			);
			yield* connection.executeRaw(buildWorkoutMigrationSql(workoutEntitySchema), []);
			yield* connection.executeRaw(
				buildWorkoutCompletedEventMigrationSql({
					workoutEntitySchema,
					completedEventSchema: workoutCompletedEventSchema,
				}),
				[],
			);
			yield* connection.executeRaw(buildWorkoutSetEventMigrationSql(workoutSetEventSchema), []);
			yield* connection.executeRaw(
				buildWorkoutTaxonomyMigrationSql({
					workoutEntitySchema,
					exerciseEntitySchema,
					setEventSchema: workoutSetEventSchema,
					targetProviderId: exerciseTargetProviderId,
					targetEntitySchema: exerciseTargetEntitySchema,
					equipmentProviderId: exerciseEquipmentProviderId,
					occurrenceEventSchema: workoutExerciseEventSchema,
					equipmentEntitySchema: exerciseEquipmentEntitySchema,
				}),
				[],
			);
			yield* connection.executeRaw(
				buildWorkoutToTemplateRelationshipMigrationSql(workoutToWorkoutTemplateRelationshipSchema),
				[],
			);
			yield* connection.executeRaw(
				buildWorkoutRepeatedFromRelationshipMigrationSql(workoutRepeatedFromRelationshipSchema),
				[],
			);
			yield* connection.executeRaw(
				'DO $$ BEGIN ANALYZE "entity"; ANALYZE "relationship"; ANALYZE "event"; END $$;',
				[],
			);
			yield* connection.executeRaw(buildReviewMigrationSql(mediaPluginId), []);
			reportSequence = yield* logReportRows(connection, reportSequence);
			yield* connection.executeRaw(
				buildWatchlistBacklogMigrationSql({
					mediaPluginId,
					mediaEntitySchemaSlugs: backlogEntitySchemaSlugs,
				}),
				[],
			);
			yield* connection.executeRaw(buildSeenMigrationSql(mediaPluginId), []);
			reportSequence = yield* logReportRows(connection, reportSequence);
			yield* connection.executeRaw(buildReviewConsumptionMigrationSql(mediaPluginId), []);
			reportSequence = yield* logReportRows(connection, reportSequence);
			yield* connection.executeRaw(
				buildPersonRelationshipMigrationSql(resolvedPersonRelationshipTargets),
				[],
			);
			yield* connection.executeRaw(
				buildCompanyRelationshipMigrationSql(resolvedCompanyRelationshipTargets),
				[],
			);
			yield* connection.executeRaw(
				buildGroupPersonRelationshipMigrationSql(resolvedGroupPersonRelationshipTargets),
				[],
			);
			yield* connection.executeRaw(
				buildCollectionToEntityRelationshipMigrationSql(
					addEntityToCollectionEventSchema,
					memberOfRelationshipSchema,
				),
				[],
			);
			yield* connection.executeRaw(buildMetadataToMetadataRelationshipMigrationSql(), []);
			yield* connection.executeRaw(buildReminderMigrationSql(), []);
			reportSequence = yield* logReportRows(connection, reportSequence);
			yield* connection.executeRaw(
				buildUserToEntityInLibraryMigrationSql({
					libraryEntitySchema,
					inLibraryRelationshipSchema,
					libraryEligibleEntitySchemaSlugs,
				}),
				[],
			);
			yield* connection.executeRaw(
				buildUserToEntityInLibraryMigrationSql({
					libraryEntitySchema: fitnessLibraryEntitySchema,
					libraryEligibleEntitySchemaSlugs: [exerciseEntitySchema.slug],
					inLibraryRelationshipSchema: inFitnessLibraryRelationshipSchema,
				}),
				[],
			);
			yield* connection.executeRaw(
				buildOwnedCollectionOwnershipMigrationSql(
					inLibraryRelationshipSchema,
					relationshipSchema(mediaPluginId, "media-copy"),
				),
				[],
			);
			yield* connection.executeRaw(
				buildMonitoringCollectionMigrationSql({
					libraryEntitySchema,
					monitorableEntitySchemaSlugs,
					mediaMonitoringRelationshipSchema,
				}),
				[],
			);
			yield* migrateLegacyOriginalLanguages(connection);
			yield* normalizeLegacyDescriptions(connection);
			reportSequence = yield* logReportRows(connection, reportSequence);
			return yield* readLegacyIntegrationProgressCache(connection, mediaPluginId);
		}).pipe(
			Effect.ensuring(connection.executeRaw(dropLegacyDescriptionInputsSql, []).pipe(Effect.orDie)),
		),
	);
	const legacyS3AssetMigration = yield* migrateLegacyS3Assets;
	yield* withReservedConnection((connection) =>
		connection.executeRaw(buildLegacyS3AssetReportSql(legacyS3AssetMigration), []),
	);
	reportSequence = yield* withReservedConnection((connection) =>
		logReportRows(connection, reportSequence),
	);
	const integrationSettings = yield* withReservedConnection(readLegacyIntegrationSettings);
	const invalidUrls = new Set<string>();
	for (const row of integrationSettings) {
		const provider = requireMapped(
			resolution.integrationProviders,
			mediaPluginId,
			row.provider,
			"integration provider",
		);
		if (provider.lot !== row.lot) {
			return yield* Effect.die(
				new Error(
					`Legacy integration lot does not match the current resolved provider for ${row.id}: ${row.lot}/${provider.lot}`,
				),
			);
		}
		const result = parsePropertyValuesSafe({
			properties: row.settings,
			propertiesSchema: provider.settingsSchema,
			kind: `${row.provider} legacy integration`,
		});
		if (result.success) {
			continue;
		}
		if (
			result.issues.length &&
			result.issues.every(({ path }) => path.length === 1 && path[0] === "baseUrl")
		) {
			invalidUrls.add(row.id);
			continue;
		}
		return yield* Effect.die(
			new Error(
				`Legacy integration settings failed current schema validation for ${row.id}: ${formatPropertyIssues(result.issues)}`,
			),
		);
	}
	yield* withReservedConnection((connection) =>
		migrateLegacyIntegrations(connection, {
			invalidUrls,
			installations: mediaInstallations,
			providerSlugs: integrationProviderSlugs,
		}),
	);
	const integrations = yield* IntegrationsRepository;
	const session = yield* DatabaseSession;
	yield* session.transaction(integrations.refreshClientProviderSpecificsForPlugin(mediaPluginId));
	yield* migrateIntegrationProgressCache({
		pluginId: mediaPluginId,
		cacheRows: legacyIntegrationProgressCache,
		scriptSlug: integrationProgressScript.slug,
		installationIdsByUserId: mediaInstallationIdsByUserId,
		integrations: integrationSettings
			.filter((row) => !invalidUrls.has(row.id))
			.map(({ id, userId, provider }) => ({ id, userId, provider })),
	});
	yield* migrateYoutubeMusicCache({
		pluginId: mediaPluginId,
		scriptSlug: youtubeMusicScript.slug,
		installationIds: mediaInstallations.map(({ installationId }) => installationId),
	});
	yield* withBulkConnection((connection) =>
		Effect.gen(function* () {
			yield* connection.executeRaw(buildNotificationPlatformMigrationSql(), []);
			yield* migrateWorkoutRecords(connection, {
				workoutEntitySchema,
				exerciseEntitySchema,
				eventSchema: workoutSetEventSchema,
			});
			yield* connection.executeRaw(buildHistoricalAutomationCheckSql(), []);
			yield* connection.executeRaw(buildHistoricalEnrichmentCheckSql(), []);
		}),
	);
	const enabledUserIds = yield* withReservedConnection((connection) =>
		Effect.gen(function* () {
			const rows: ReadonlyArray<unknown> = yield* connection.execute(
				'SELECT u."id" FROM "user" u JOIN "old_user" legacy ON legacy."id" = u."id" WHERE u."disabled_at" IS NULL ORDER BY u."id"',
				[],
				undefined,
			);
			return yield* Effect.orDie(
				Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })))(rows),
			);
		}),
	);
	const folds = yield* FoldMarks;
	yield* session.transaction(
		folds.queueRebuilds(
			enabledUserIds.flatMap(({ id }) =>
				[mediaPluginId, fitnessPluginId].map((pluginId) => ({
					userId: UserId.make(id),
					pluginId: PluginId.make(pluginId),
				})),
			),
		),
	);
	reportSequence = yield* withReservedConnection((connection) =>
		logReportRows(connection, reportSequence),
	);

	const elapsedSeconds = Math.round(((yield* Clock.currentTimeMillis) - startedAtMs) / 1000);
	yield* Effect.logInfo("legacy data migration finished").pipe(
		Effect.annotateLogs({ elapsedSeconds }),
	);
	return yield* Effect.void;
});
