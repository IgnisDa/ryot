import type { SandboxRunError } from "@ryot-io/contract/errors";
import type { PopulateEntitiesBody } from "@ryot-io/contract/modules/live-updates/messages";
import type { SandboxProviderId, UserId } from "@ryot-io/contract/schema/brands";
import {
	entityWatchRecipe,
	type EntityWatchResult,
	loadEntityWatches,
} from "@ryot-io/ryotql-recipes/entities";
import { Array as Arr, DateTime, Effect } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { RyotQLService } from "#modules/ryotql/service";

import { TranslationsService } from "./localization/service";
import {
	EntityPopulationTrigger,
	type PopulationExecution,
	userPopulationRequest,
} from "./population-trigger";
import { ProviderAssetsService } from "./providers/assets";
import { makeEntityRetentionRepository } from "./retention/repository";

type WatchedEntity = EntityWatchResult[number];

type WorkStatus = WatchedEntity["populationStatus"];
type ProvidedEntity = WatchedEntity & {
	readonly externalId: string;
	readonly providerId: SandboxProviderId;
};

type PopulatePrincipal = {
	readonly userId: UserId;
	readonly accountUserId: UserId;
	readonly preferredLanguage: null | string;
};

const incomplete = (status: WorkStatus) =>
	status.availability === "missing" || status.availability === "partial";

const active = (status: WorkStatus) =>
	status.state === "queued" || status.state === "running" || status.state === "retrying";

const missingData = (status: WorkStatus) => incomplete(status) && status.state === "idle";

/** Work a page can start, or bring forward while it is still queued. */
const askable = (status: WorkStatus, interactive: boolean) =>
	status.state === "idle" || (interactive && status.state === "queued");

/** A provider that cannot do the work leaves the page with what it holds. */
const whereSupported = <R>(request: Effect.Effect<boolean, SandboxRunError, R>) =>
	request.pipe(
		Effect.catchTag("SandboxRunError", (error) =>
			error.kind === "missing-artifact" || error.kind === "invalid-input"
				? Effect.succeed(false)
				: Effect.fail(error),
		),
	);

/** Related state follows only full requests. An interactive ask outranks base-only work and raises a full request that is still queued. */
const awaitingFull = (row: WatchedEntity) =>
	incomplete(row.populationStatus) &&
	active(row.populationStatus) &&
	(row.relatedPopulationStatus.state === "queued" || !active(row.relatedPopulationStatus));

/** A stale entity gets one refresh try per day, so a provider that keeps failing is not asked on every page view. */
const refreshAttempt = (populatedAt: string, now: DateTime.Utc) =>
	`stale:${populatedAt}:${DateTime.formatIsoDate(now)}`;

/**
 * Turns one page's ask into provider work. Missing data and data older than its schema's refresh interval queue a job per
 * entity, and an ask for assets fetches the full image set once details are settled; everything else costs nothing.
 */
export const makeEntityPopulation = Effect.gen(function* () {
	const ryotql = yield* RyotQLService;
	const definitions = yield* DefinitionRepository;
	const retention = yield* makeEntityRetentionRepository;
	const translations = yield* TranslationsService;
	const assets = yield* ProviderAssetsService;
	const trigger = yield* EntityPopulationTrigger;

	const refreshIntervals = (rows: ReadonlyArray<WatchedEntity>) =>
		definitions.findEntitySchemaRefreshIntervals(
			Arr.dedupeWith(
				rows.flatMap(({ entitySchemaSlug, entitySchemaPluginId }) =>
					entitySchemaPluginId === null
						? []
						: [{ slug: entitySchemaSlug, pluginId: entitySchemaPluginId }],
				),
				(left, right) => left.slug === right.slug && left.pluginId === right.pluginId,
			),
		);

	const request = Effect.fn("EntityPopulation.request")(function* (
		principal: PopulatePrincipal,
		body: PopulateEntitiesBody,
	) {
		const [first, ...rest] = body.entityIds;
		if (first === undefined) {
			return;
		}
		const recipe = entityWatchRecipe;
		const rows = yield* loadEntityWatches([first, ...rest], (entityIds) =>
			Effect.gen(function* () {
				const response = yield* ryotql.executeForUser(
					principal.userId,
					principal.preferredLanguage,
					"kernel",
					{ arguments: { entityIds }, source: { kind: "inline", document: recipe.document } },
					"internal",
				);
				return yield* Effect.fromResult(recipe.decode(response)).pipe(Effect.orDie);
			}),
		);
		yield* retention.retain(rows.map(({ id }) => id));
		const intervals = yield* refreshIntervals(rows);
		const now = yield* DateTime.now;
		const interactive = body.interest !== "visible";
		const lane = interactive ? "interactive" : "background";

		const populate = (row: ProvidedEntity, execution: PopulationExecution) =>
			userPopulationRequest({
				lane,
				execution,
				entityId: row.id,
				externalId: row.externalId,
				providerId: row.providerId,
				initiator: principal.userId,
				entitySchemaSlug: row.entitySchemaSlug,
				accountUserId: principal.accountUserId,
				entitySchemaPluginId: row.entitySchemaPluginId,
				userId: row.ownership === "own" ? principal.userId : null,
			}).pipe(Effect.flatMap(trigger.request));

		const staleSince = (row: WatchedEntity) => {
			const days = intervals.get(`${row.entitySchemaPluginId}:${row.entitySchemaSlug}`);
			if (days === undefined || row.populatedAt === null) {
				return null;
			}
			const expires = DateTime.add(DateTime.makeUnsafe(row.populatedAt), { days });
			return DateTime.isGreaterThan(now, expires) ? row.populatedAt : null;
		};

		yield* Effect.forEach(
			rows,
			(row) =>
				Effect.gen(function* () {
					const { externalId, providerId } = row;
					if (externalId === null || providerId === null) {
						return;
					}
					const provided = { ...row, externalId, providerId };
					const populatedAt = staleSince(row);
					if (missingData(row.populationStatus)) {
						yield* populate(provided, { level: interactive ? "full" : "base" });
						return;
					}
					if (interactive && awaitingFull(row)) {
						yield* populate(provided, { level: "full" });
						return;
					}
					if (populatedAt !== null && row.populationStatus.state === "idle") {
						yield* populate(provided, {
							mode: "refresh",
							level: interactive ? "full" : "base",
							attempt: refreshAttempt(populatedAt, now),
						});
						return;
					}
					if (interactive && row.populatedAt !== null && missingData(row.relatedPopulationStatus)) {
						yield* populate(provided, { level: "full" });
						return;
					}
					const target = {
						lane,
						externalId,
						providerId,
						entityId: row.id,
						userId: principal.userId,
						entitySchemaSlug: row.entitySchemaSlug,
						entitySchemaPluginId: row.entitySchemaPluginId,
					} as const;
					if (
						principal.preferredLanguage !== null &&
						row.translationStatus.availability === "missing" &&
						askable(row.translationStatus, interactive)
					) {
						yield* whereSupported(
							translations.requestFill({ ...target, language: principal.preferredLanguage }),
						);
					}
					// Details still arriving would outdate the images; their settlement makes the page ask again.
					if (
						body.interest === "assets" &&
						incomplete(row.assetStatus) &&
						askable(row.assetStatus, interactive) &&
						!active(row.populationStatus)
					) {
						yield* whereSupported(assets.request(target));
					}
				}),
			{ discard: true },
		);
	});

	return { request };
});
