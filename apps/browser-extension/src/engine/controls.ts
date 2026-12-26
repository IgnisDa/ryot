import {
	BrowserConfiguration,
	type BrowserIntegration,
} from "@ryot-io/contract/modules/browser-sources/connection";
import { isExcludedBrowserSite } from "@ryot-io/contract/modules/browser-sources/sites";
import { ClientCompatibility } from "@ryot-io/contract/modules/system/client-compatibility";
import { IntegrationId } from "@ryot-io/contract/schema/brands";
import { DisplayText } from "@ryot-io/i18n/message";
import { Effect, Schema } from "effect";

import { accessOf, isAllowed } from "./gate";
import { type Outbox, recognitionKey } from "./outbox";
import type { RyotServer } from "./server";
import { type Connection, items, LocaleCatalogs, Problem } from "./state";
import type { Store } from "./store";

/** What an integration is doing on the page a person is looking at. */
const PageStatus = Schema.Struct({
	integrationId: IntegrationId,
	label: Schema.NullOr(DisplayText),
	state: Schema.Literals([
		"idle",
		"paused",
		"blocked",
		"excluded",
		"observing",
		"not-allowed",
		"recognizing",
		"unrecognized",
	]),
});
export type PageStatus = typeof PageStatus.Type;

export const ExtensionStatus = Schema.Struct({
	paused: Schema.Boolean,
	catalogs: LocaleCatalogs,
	grants: items.grants.schema,
	pages: Schema.Array(PageStatus),
	problem: Schema.NullOr(Problem),
	compatibility: ClientCompatibility,
	origin: Schema.NullOr(Schema.String),
	configuration: Schema.NullOr(BrowserConfiguration),
});
export type ExtensionStatus = typeof ExtensionStatus.Type;

/** What a person sees and changes from the extension's own pages. */
export const makeControls = (store: Store, outbox: Outbox, server: RyotServer) => {
	return {
		disconnect: server.revoke.pipe(Effect.andThen(store.clear)),
		setPaused: (paused: boolean) => store.write(items.paused, paused),
		connect: Effect.fn("Controls.connect")(function* (connection: Connection) {
			const previous = yield* store.read(items.connection);
			if (previous && previous.origin !== connection.origin) {
				yield* store.clear;
			}
			yield* store.write(items.connection, connection);
			yield* outbox.refresh;
		}),
		/** Allows an integration everything it asks for now, or takes that back. */
		setAllowed: Effect.fn("Controls.setAllowed")(function* (
			integrationId: IntegrationId,
			allowed: boolean,
		) {
			const integration = (yield* store.read(items.configuration))?.integrations.find(
				({ id }) => id === integrationId,
			);
			yield* store.update(items.grants, ({ [integrationId]: _previous, ...grants }) =>
				allowed && integration ? { ...grants, [integrationId]: accessOf(integration) } : grants,
			);
		}),
		setExcluded: Effect.fn("Controls.setExcluded")(function* (
			integrationId: IntegrationId,
			change: { readonly site: string; readonly excluded: boolean },
		) {
			const excludedSites = yield* server.excludeSite(integrationId, change);
			yield* store.update(items.configuration, (configuration) =>
				configuration
					? {
							...configuration,
							integrations: configuration.integrations.map((integration) =>
								integration.id === integrationId ? { ...integration, excludedSites } : integration,
							),
						}
					: null,
			);
		}),
		status: Effect.fn("Controls.status")(function* (
			tab: null | { readonly id: number; readonly url: string },
		): Effect.fn.Return<ExtensionStatus> {
			const connection = yield* store.read(items.connection);
			const configuration = yield* store.read(items.configuration);
			const grants = yield* store.read(items.grants);
			const paused = yield* store.read(items.paused);
			const pageStatus = Effect.fnUntraced(function* (
				integration: BrowserIntegration,
			): Effect.fn.Return<PageStatus> {
				const status = (state: PageStatus["state"], label: PageStatus["label"] = null) => ({
					label,
					state,
					integrationId: integration.id,
				});
				if (integration.blocked !== null) {
					return status("blocked");
				}
				if (!isAllowed(integration, grants)) {
					return status("not-allowed");
				}
				if (tab !== null && isExcludedBrowserSite(tab.url, integration.excludedSites)) {
					return status("excluded");
				}
				if (paused) {
					return status("paused");
				}
				if (tab === null) {
					return status("idle");
				}
				const observed =
					integration.observe.kind === "playback"
						? (yield* store.read(items.playbacks)).findLast(({ tabId }) => tabId === tab.id)
						: yield* store.read(items.visit);
				if (observed?.tabId !== tab.id) {
					return status("idle");
				}
				if (!integration.recognizes) {
					return status("observing");
				}
				const key = recognitionKey(integration, observed.page);
				const recognition = (yield* store.read(items.recognitions)).find(
					(entry) => entry.key === key,
				);
				if (!recognition) {
					return status("recognizing");
				}
				return recognition.result === null
					? status("unrecognized")
					: status("observing", recognition.result.label);
			});

			return {
				grants,
				paused,
				configuration,
				origin: connection?.origin ?? null,
				catalogs: yield* store.read(items.catalogs),
				compatibility: yield* store.read(items.compatibility),
				pages: yield* Effect.forEach(configuration?.integrations ?? [], pageStatus),
				problem: connection && !connection.tokens ? "signed-out" : yield* store.read(items.problem),
			};
		}),
	};
};
