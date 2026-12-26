import {
	ClientPagePreparationError,
	type PreparedClientPage,
} from "@ryot-io/contract/modules/pages/schemas";
import type { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import { EntityBrowserSavedViewSettings } from "@ryot-io/contract/modules/saved-views/schemas";
import { notFound } from "@tanstack/react-router";
import { Effect, Schema } from "effect";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

const entityBrowserRendererNames = new Set(["Entity browser", "Collection browser"]);

const entityBrowserSettings = (prepared: PreparedClientPage) => {
	const { renderer, settings } = prepared.context;
	if (renderer.kind !== "kernel" || !entityBrowserRendererNames.has(renderer.name)) {
		return Effect.succeed(null);
	}
	return Schema.decodeUnknownEffect(EntityBrowserSavedViewSettings)(settings);
};

export const validateSavedViewSearch = (search: Record<string, unknown>) => ({
	add: search.add === true || search.add === "true" ? true : undefined,
	q: typeof search.q === "string" && search.q !== "" ? search.q : undefined,
	sort: typeof search.sort === "string" && search.sort !== "" ? search.sort : undefined,
	layout: typeof search.layout === "string" && search.layout !== "" ? search.layout : undefined,
	search: typeof search.search === "string" && search.search !== "" ? search.search : undefined,
	dialog: typeof search.dialog === "string" && search.dialog !== "" ? search.dialog : undefined,
	filters: typeof search.filters === "string" && search.filters !== "" ? search.filters : undefined,
	entityId:
		typeof search.entityId === "string" && search.entityId !== "" ? search.entityId : undefined,
});

const isPreparationError = Schema.is(ClientPagePreparationError);

export const loadSavedView = Effect.fn("loadSavedView")(function* (
	scope: ApiScope,
	reference: SavedViewReference,
	viewPath: string,
) {
	const [prepared, preference] = yield* Effect.all(
		[
			Effect.flatMap(AuthenticatedApi, (api) =>
				bindAuthenticatedGroup(api, "pages")(scope, (group) =>
					group.prepare({ payload: { target: { reference, kind: "saved-view" } } }),
				),
			).pipe(
				Effect.catchTag("AuthenticatedApiError", (error) =>
					isPreparationError(error.cause) && error.cause.reason.code === "saved-view-unavailable"
						? Effect.die(notFound())
						: Effect.fail(error),
				),
			),
			Effect.flatMap(AuthenticatedApi, (api) =>
				bindAuthenticatedGroup(api, "applications")(scope, (group) =>
					group.pagePreference({ query: { href: viewPath } }),
				),
			),
		],
		{ concurrency: "unbounded" },
	);
	const entityBrowser = yield* entityBrowserSettings(prepared);
	return { clientPage: { prepared, savedView: { preference, entityBrowser } } };
});

export type SavedViewDocument = Effect.Success<ReturnType<typeof loadSavedView>>["clientPage"];
