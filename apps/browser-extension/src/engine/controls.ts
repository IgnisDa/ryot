import {
	BrowserConfiguration,
	type BrowserIntegration,
} from "@ryot-io/contract/modules/browser-sources/connection";
import { isExcludedBrowserSite } from "@ryot-io/contract/modules/browser-sources/sites";
import { PluginLocaleCatalogs } from "@ryot-io/contract/modules/plugins/schemas";
import { ClientCompatibility } from "@ryot-io/contract/modules/system/client-compatibility";
import { IntegrationId } from "@ryot-io/contract/schema/brands";
import { DisplayText } from "@ryot-io/i18n/message";
import { Context, Effect, Layer, Schema } from "effect";

import { Connections } from "./connection";
import { grantFor, isAllowed } from "./gate";
import { Outbox, recognitionKey } from "./outbox";
import { RyotServer } from "./server";
import { type Connection, items, Problem } from "./state";
import { Store } from "./store";

/** What an integration is doing on the page a person is looking at. */
const PageStatus = Schema.Struct({
	integrationId: IntegrationId,
	label: Schema.NullOr(DisplayText),
	state: Schema.Literals([
		"idle",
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
	grants: items.grants.schema,
	pages: Schema.Array(PageStatus),
	problem: Schema.NullOr(Problem),
	compatibility: ClientCompatibility,
	origin: Schema.NullOr(Schema.String),
	catalogs: PluginLocaleCatalogs.fields.catalogs,
	configuration: Schema.NullOr(BrowserConfiguration),
});
export type ExtensionStatus = typeof ExtensionStatus.Type;

/** What a person sees and changes from the extension's own pages. */
export class Controls extends Context.Service<Controls>()(
	"@ryot-io/browser-extension/engine/controls",
	{
		make: Effect.gen(function* () {
			const store = yield* Store;
			const outbox = yield* Outbox;
			const server = yield* RyotServer;
			const connections = yield* Connections;

			const pageStatus = Effect.fnUntraced(function* (
				integration: BrowserIntegration,
				tab: null | { readonly id: number; readonly url: string },
			): Effect.fn.Return<PageStatus> {
				const status = (state: PageStatus["state"], label: PageStatus["label"] = null) => ({
					label,
					state,
					integrationId: integration.id,
				});
				if (integration.blocked !== null) {
					return status("blocked");
				}
				if (!isAllowed(integration, yield* store.read(items.grants))) {
					return status("not-allowed");
				}
				if (tab === null || (yield* store.read(items.paused))) {
					return status("idle");
				}
				if (isExcludedBrowserSite(tab.url, integration.excludedSites)) {
					return status("excluded");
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
				disconnect: connections.revoke.pipe(Effect.andThen(store.clear)),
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
						allowed && integration ? { ...grants, [integrationId]: grantFor(integration) } : grants,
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
										integration.id === integrationId
											? { ...integration, excludedSites }
											: integration,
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
					return {
						configuration,
						origin: connection?.origin ?? null,
						grants: yield* store.read(items.grants),

						paused: yield* store.read(items.paused),
						catalogs: yield* store.read(items.catalogs),
						compatibility: yield* store.read(items.compatibility),
						problem:
							connection && !connection.tokens ? "signed-out" : yield* store.read(items.problem),
						pages: yield* Effect.forEach(configuration?.integrations ?? [], (integration) =>
							pageStatus(integration, tab),
						),
					};
				}),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
