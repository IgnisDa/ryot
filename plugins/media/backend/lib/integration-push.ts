import type { AutomationContext } from "@ryot-app/plugin-backend-sdk/automation";
import {
	executeRyotqlRecipe,
	type IntegrationRecord,
	type ListIntegrationsOptions,
	readAllPages,
	type ScriptHost,
} from "@ryot-app/plugin-backend-sdk/core";
import { asArray, asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect } from "@ryot-app/plugin-kit/effect";
import type { EntityReadResult } from "@ryot-app/plugin-kit/ryotql";

import { providerSlugRecipe } from "../../shared/provider-recipes";
import { fetchEntity } from "./host-reads";

export type IntegrationPushHost = Pick<
	ScriptHost,
	"log" | "httpCall" | "executeRyotql" | "listIntegrations" | "getUserPreferences"
>;

export const normalizeBaseUrl = (value: unknown) =>
	typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";

export const parseJsonBody = (
	result: Effect.Success<ReturnType<IntegrationPushHost["httpCall"]>>,
): unknown => {
	const body = result.body;
	if (typeof body !== "string" || !body.trim()) {
		return null;
	}
	try {
		return JSON.parse(body) as unknown;
	} catch {
		return null;
	}
};

export const integrationsDisabledForUser = (host: IntegrationPushHost) =>
	host.getUserPreferences().pipe(Effect.map((preferences) => preferences.disableIntegrations));

export const logPushFailure = (
	host: IntegrationPushHost,
	integration: string,
	error: { readonly message: string },
) =>
	host
		.log([
			{
				level: "warning",
				attributes: { error: error.message },
				message: `${integration} push failed`,
			},
		])
		.pipe(
			Effect.orElseSucceed(() => null),
			Effect.asVoid,
		);

export const listActiveIntegrations = Effect.fnUntraced(function* (
	host: IntegrationPushHost,
	provider: NonNullable<ListIntegrationsOptions["provider"]>,
) {
	return yield* readAllPages((cursor) =>
		host.listIntegrations({
			provider,
			isDisabled: false,
			...(cursor === undefined ? {} : { cursor }),
		}),
	);
});

export const resolveEntityProviderSlug = (
	host: IntegrationPushHost,
	entity: EntityReadResult["items"][number],
) =>
	entity.providerId
		? executeRyotqlRecipe(host.executeRyotql, providerSlugRecipe, { providerId: entity.providerId })
		: Effect.succeed(null);

export const collectionSyncMatches = (integration: IntegrationRecord, collectionId: string) => {
	const specifics = asRecord(integration.providerSpecifics);
	const ids =
		specifics && Array.isArray(specifics["syncCollectionIds"])
			? specifics["syncCollectionIds"]
			: [];
	return ids.includes(collectionId);
};

type ArrTarget = {
	readonly label: "Radarr" | "Sonarr";
	readonly resource: "movie" | "series";
	readonly idField: "tmdbId" | "tvdbId";
	readonly provider: "radarr" | "sonarr";
	readonly entitySchemaSlug: "show" | "movie";
	readonly providerSlug: "show.tvdb" | "movie.tmdb";
	readonly addOptions: Readonly<Record<string, boolean>>;
};

const pushToArr = (
	host: IntegrationPushHost,
	target: ArrTarget,
	integration: IntegrationRecord,
	externalId: string,
) => {
	const specifics = asRecord(integration.providerSpecifics);
	const baseUrl = normalizeBaseUrl(specifics?.["baseUrl"]);
	const apiKey = specifics?.["apiKey"];
	if (!specifics || !baseUrl || typeof apiKey !== "string") {
		return Effect.void;
	}

	const requestBody = {
		monitored: true,
		addOptions: target.addOptions,
		tags: asArray(specifics["tagIds"]),
		[target.idField]: Number(externalId),
		rootFolderPath: specifics["rootFolderPath"],
		qualityProfileId: Number(specifics["profileId"]),
	};

	return host
		.httpCall("POST", `${baseUrl}/api/v3/${target.resource}`, {
			body: JSON.stringify(requestBody),
			headers: { "X-Api-Key": apiKey, "Content-Type": "application/json" },
		})
		.pipe(
			Effect.asVoid,
			Effect.catch((error) => logPushFailure(host, target.label, error)),
		);
};

/**
 * Adds the entity a kernel collection event added to every active `target` integration that syncs
 * that collection, when the entity comes from the integration's provider.
 */
export const pushCollectionEntityToArr = (
	host: IntegrationPushHost,
	automation: AutomationContext,
	target: ArrTarget,
) => {
	const payload = automation.payload;
	if (
		payload.category !== "change" ||
		payload.resource !== "event" ||
		payload.operation !== "create"
	) {
		return Effect.succeed({});
	}

	return Effect.gen(function* () {
		const event = payload.after;
		if (
			event.entitySchemaPluginId !== null ||
			event.eventSchemaPluginId !== null ||
			event.entitySchemaSlug !== "collection" ||
			event.eventSchemaSlug !== "add-entity-to-collection"
		) {
			return {};
		}
		const entitySchemaSlug = event.properties["entitySchemaSlug"];
		const entityId = event.properties["entityId"];
		if (entitySchemaSlug !== target.entitySchemaSlug || typeof entityId !== "string") {
			return {};
		}
		const [disabled, integrations] = yield* Effect.all(
			[integrationsDisabledForUser(host), listActiveIntegrations(host, target.provider)],
			{ concurrency: "unbounded" },
		);
		if (disabled) {
			return {};
		}
		const matching = integrations.filter((integration) =>
			collectionSyncMatches(integration, event.entityId),
		);
		if (matching.length === 0) {
			return {};
		}
		const entity = yield* fetchEntity(host, entityId);
		const providerSlug = yield* resolveEntityProviderSlug(host, entity);
		const externalId = entity.externalId;
		if (providerSlug !== target.providerSlug || !externalId) {
			return {};
		}
		yield* Effect.forEach(
			matching,
			(integration) => pushToArr(host, target, integration, externalId),
			{ discard: true, concurrency: 1 },
		);
		return {};
	});
};
