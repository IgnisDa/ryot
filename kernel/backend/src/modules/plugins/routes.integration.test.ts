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

import { PluginRevisionClients } from "./catalog/revision-client";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "./packages/revision.test-support";
import { servePluginRevisionClient } from "./routes";

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");

const clientPackage = (slug: string) => {
	const base = revisionPackage(slug);
	const manifest = {
		...base.manifest,
		client: {
			homeView: null,
			routes: { "/": "screen" },
			entities: { [`${slug}-entity`]: {} },
			capabilities: ["keep-awake"] as const,
			assistantStarters: [{ key: "test.fixture" }],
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

layer(PluginRevisionClients.layer.pipe(Layer.provideMerge(revisionDatabaseLayer)))((test) => {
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
					capabilities: ["keep-awake"],
					clientEntities: { "system-entity": {} },
					assistantStarters: [{ key: "test.fixture" }],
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
					hasRootRoute: false,
					clientEntities: null,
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
