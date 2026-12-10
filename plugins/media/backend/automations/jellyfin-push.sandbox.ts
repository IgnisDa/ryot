import { defineAutomation } from "@ryot-io/plugin-backend-sdk/automation";
import type { IntegrationRecord } from "@ryot-io/plugin-backend-sdk/core";
import { asArray, asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import {
	providerSettings,
	serverUrlSetting,
	stringSetting,
} from "../integrations/provider-settings";
import { fetchEntity } from "../lib/host-reads";
import {
	type IntegrationPushHost,
	integrationsDisabledForUser,
	listActiveIntegrations,
	logPushFailure,
	normalizeBaseUrl,
	parseJsonBody,
	resolveEntityProviderSlug,
} from "../lib/integration-push";
import { completableEntitySchemaSlugs, eventTarget, singleAttempt } from "./triggers";

const JELLYFIN_AUTH_HEADER =
	'MediaBrowser Client="Ryot", Device="Ryot", DeviceId="ryot-integration", Version="2.0.0"';

type JellyfinSession = { readonly userId: string; readonly accessToken: string };
type JellyfinItem = { readonly title: null | string; readonly tmdbId: null | string };

const authenticateJellyfin = (
	host: IntegrationPushHost,
	baseUrl: string,
	username: string,
	password: unknown,
) =>
	host
		.httpCall("POST", `${baseUrl}/Users/AuthenticateByName`, {
			headers: { "Content-Type": "application/json", "X-Emby-Authorization": JELLYFIN_AUTH_HEADER },
			body: JSON.stringify({
				Username: username,
				Pw: typeof password === "string" ? password : "",
			}),
		})
		.pipe(
			Effect.map((result): null | JellyfinSession => {
				const payload = asRecord(parseJsonBody(result));
				const user = asRecord(payload?.["User"]);
				const accessToken = payload?.["AccessToken"];
				const userId = user?.["Id"];
				return typeof accessToken === "string" && typeof userId === "string"
					? { userId, accessToken }
					: null;
			}),
			Effect.orElseSucceed(() => null),
		);

const findJellyfinItemId = (
	host: IntegrationPushHost,
	baseUrl: string,
	session: JellyfinSession,
	item: JellyfinItem,
) => {
	const params = new URLSearchParams();
	params.set("Recursive", "true");
	params.set("Fields", "ProviderIds");
	params.set("IncludeItemTypes", "Movie,Series");
	if (item.title) {
		params.set("SearchTerm", item.title);
	}

	return host
		.httpCall(
			"GET",
			`${baseUrl}/Users/${encodeURIComponent(session.userId)}/Items?${params.toString()}`,
			{ headers: { "X-Emby-Token": session.accessToken } },
		)
		.pipe(
			Effect.map((result) => {
				const payload = asRecord(parseJsonBody(result));
				const items = asArray(payload?.["Items"]);
				if (item.tmdbId) {
					const matched = items.find((value) => {
						const entry = asRecord(value);
						const providerIds = asRecord(entry?.["ProviderIds"]);
						return String(providerIds?.["Tmdb"]) === item.tmdbId;
					});
					const matchedId = asRecord(matched)?.["Id"];
					if (typeof matchedId === "string") {
						return matchedId;
					}
				}
				if (item.title) {
					const title = item.title.toLowerCase();
					const matched = items.find((value) => {
						const name = asRecord(value)?.["Name"];
						return typeof name === "string" && name.toLowerCase() === title;
					});
					const matchedId = asRecord(matched)?.["Id"];
					return typeof matchedId === "string" ? matchedId : null;
				}
				return null;
			}),
			Effect.orElseSucceed(() => null),
		);
};

const markPlayedInJellyfin = (
	host: IntegrationPushHost,
	integration: IntegrationRecord,
	item: JellyfinItem,
) => {
	const specifics = asRecord(integration.providerSpecifics);
	const baseUrl = normalizeBaseUrl(specifics?.["baseUrl"]);
	const username = specifics?.["username"];
	if (!baseUrl || typeof username !== "string") {
		return Effect.void;
	}

	return Effect.gen(function* () {
		const session = yield* authenticateJellyfin(host, baseUrl, username, specifics?.["password"]);
		if (!session) {
			return;
		}
		const itemId = yield* findJellyfinItemId(host, baseUrl, session, item);
		if (!itemId) {
			return;
		}
		yield* host
			.httpCall(
				"POST",
				`${baseUrl}/Users/${encodeURIComponent(session.userId)}/PlayedItems/${encodeURIComponent(itemId)}`,
				{ headers: { "X-Emby-Token": session.accessToken } },
			)
			.pipe(
				Effect.asVoid,
				Effect.catch((error) => logPushFailure(host, "Jellyfin", error)),
			);
	});
};

export default defineAutomation({
	retry: singleAttempt,
	name: "jellyfin push",
	slug: "media.jellyfin-push",
	trigger: {
		executionScope: "user",
		targets: completableEntitySchemaSlugs.map((slug) => eventTarget(`${slug}:complete`)),
		inputProjection: { event: { compareProperties: [], properties: ["completionSilent"] } },
	},
	integrationProviders: [
		{
			entitlement: "pro",
			slug: "jellyfin_push",
			name: catalogMessage("integration-provider.jellyfin-push.name"),
			description: catalogMessage("integration-provider.jellyfin-push.description"),
			settingsSchema: providerSettings("jellyfin_push", {
				username: stringSetting(catalogMessage("property.username"), "Jellyfin username"),
				baseUrl: serverUrlSetting(catalogMessage("property.base-url"), "Jellyfin instance URL"),
				password: stringSetting(
					catalogMessage("property.password"),
					"Jellyfin password",
					false,
					true,
				),
			}),
		},
	],
	run: ({ automation }, host) => {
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
			if (event.properties["completionSilent"] === true) {
				return {};
			}
			const entitySchemaSlug = event.entitySchemaSlug;
			if (entitySchemaSlug !== "movie" && entitySchemaSlug !== "show") {
				return {};
			}
			const [disabled, integrations] = yield* Effect.all(
				[integrationsDisabledForUser(host), listActiveIntegrations(host, "jellyfin_push")],
				{ concurrency: "unbounded" },
			);
			if (disabled || integrations.length === 0) {
				return {};
			}
			const entity = yield* fetchEntity(host, event.entityId);
			const providerSlug = yield* resolveEntityProviderSlug(host, entity);
			const tmdbId = providerSlug === `${entitySchemaSlug}.tmdb` ? entity.externalId : null;
			const title = entity.name || null;
			if (!tmdbId && !title) {
				return {};
			}
			yield* Effect.forEach(
				integrations,
				(integration) => markPlayedInJellyfin(host, integration, { title, tmdbId }),
				{ discard: true, concurrency: 1 },
			);
			return {};
		});
	},
});
