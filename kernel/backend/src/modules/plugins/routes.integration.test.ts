import { expect } from "bun:test";

import {
	PluginNotFoundError,
	PluginRevisionClient,
} from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, UserId } from "@ryot-io/contract/schema/brands";
import { manifestCatalogs } from "@ryot-io/contract/testing";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Schema } from "effect";
import type { HttpServerResponse } from "effect/http";

import { PluginMessageRegistryLive } from "./catalog/messages";
import { PluginCatalogVersions } from "./catalog/version";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "./packages/revision.test-support";
import { servePluginMessages, servePluginRevisionClient } from "./routes";

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");

const clientPackage = (slug: string) => {
	const base = revisionPackage(slug);
	const manifest = {
		...base.manifest,
		client: {
			homeView: null,
			routes: { "/": "screen" },
			capabilities: ["keep-awake"] as const,
			assistantStarters: [{ key: "test.fixture" }],
			entities: {
				[`${slug}-imported`]: {},
				[`${slug}-entity`]: { createRoute: "/system-entities/new" },
			},
			exports: {
				card: {
					entry: "client/card.tsx",
					kind: "component" as const,
					automaticEntityPresentations: false,
				},
				screen: {
					kind: "page" as const,
					entry: "client/screen.tsx",
					settingsSchema: { fields: {} },
					automaticEntityPresentations: false,
				},
			},
		},
	};
	return { ...base, manifest, catalogs: manifestCatalogs(manifest) };
};

const body = (response: HttpServerResponse.HttpServerResponse) =>
	Schema.decodeEffect(Schema.fromJsonString(PluginRevisionClient))(
		response.body._tag === "Uint8Array" ? new TextDecoder().decode(response.body.body) : "",
	);

layer(
	Layer.merge(PluginMessageRegistryLive, PluginCatalogVersions.layer).pipe(
		Layer.provideMerge(revisionDatabaseLayer),
	),
)((test) => {
	test.effect(
		"serves plugin messages as immutable only at the caller's current catalog version",
		() =>
			Effect.gen(function* () {
				const versions = yield* PluginCatalogVersions;
				yield* installRevisionPackage(revisionPackage("messages"), owner);
				const before = yield* versions.forUser(owner);
				const serve = (catalogVersion: string) =>
					servePluginMessages({ locale: "en", userId: owner, catalogVersion });
				expect((yield* serve(before)).headers["cache-control"]).toBe(
					"private, max-age=31536000, immutable",
				);
				yield* installRevisionPackage(revisionPackage("more-messages"), owner);
				expect((yield* serve(before)).headers["cache-control"]).toBe("no-store");
			}),
		testTimeout,
	);

	test.effect(
		"serves a visible revision's client catalog data as immutable per content hash",
		() =>
			Effect.gen(function* () {
				const system = yield* installRevisionPackage(clientPackage("system"));
				const response = yield* servePluginRevisionClient({
					userId: recipient,
					contentHash: "system-v1",
					pluginId: PluginId.make(system.pluginId),
				});

				expect(response.status).toBe(200);
				expect(response.headers["cache-control"]).toBe("private, max-age=31536000, immutable");
				expect(yield* body(response)).toEqual({
					hasRootRoute: true,
					gettingStarted: null,
					capabilities: ["keep-awake"],
					assistantStarters: [{ key: "test.fixture" }],
					createRoutes: { "system-entity": "/system-entities/new" },
				});
			}),
		testTimeout,
	);

	test.effect(
		"serves a private revision only to its owner and only for its own content hash",
		() =>
			Effect.gen(function* () {
				const plain = yield* installRevisionPackage(revisionPackage("plain"), owner);
				const pluginId = PluginId.make(plain.pluginId);
				const served = yield* servePluginRevisionClient({
					pluginId,
					userId: owner,
					contentHash: "plain-v1",
				});
				expect(yield* body(served)).toEqual({
					createRoutes: null,
					hasRootRoute: false,
					gettingStarted: null,
					assistantStarters: null,
				});

				for (const input of [
					{ pluginId, userId: recipient, contentHash: "plain-v1" },
					{ pluginId, userId: owner, contentHash: "plain-v2" },
				]) {
					assertExitFails(
						yield* Effect.exit(servePluginRevisionClient(input)),
						new PluginNotFoundError({ reason: { pluginId, code: "plugin-not-found" } }),
					);
				}
			}),
		testTimeout,
	);
});
