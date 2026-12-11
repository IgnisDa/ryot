import { describe, expect } from "bun:test";

import { objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Result } from "effect";

import { DemoOperationProtected } from "../../auth-middleware";
import { mutationPolicy } from "../../http-annotations";
import { UserId } from "../../schema/brands";
import {
	decodePluginCatalogInvalidatedMessage,
	encodePluginCatalogInvalidatedMessage,
	PLUGIN_CATALOG_CONNECTED_EVENT,
	PLUGIN_CATALOG_INVALIDATED_EVENT,
	PluginCatalogEventStream,
	PluginsGroup,
} from "./contract";

describe("PluginsGroup", () => {
	it("defines the authenticated plugin event stream", () => {
		const endpoint = PluginsGroup.endpoints.events;

		expect(endpoint.method).toBe("GET");
		expect(endpoint.path).toBe("/plugins/events");
		expect(endpoint.middlewares.size).toBeGreaterThan(0);
		expect(endpoint.success.has(PluginCatalogEventStream)).toBe(true);
		expect(PluginCatalogEventStream.contentType).toBe("text/event-stream");
	});

	it.effect(
		"exports payload-free event names separately from the broadcast message",
		() =>
			Effect.gen(function* () {
				expect(PLUGIN_CATALOG_CONNECTED_EVENT).toBe("connected");
				expect(PLUGIN_CATALOG_INVALIDATED_EVENT).toBe("catalog-invalidated");

				const encoded = yield* Effect.fromResult(
					encodePluginCatalogInvalidatedMessage({ userId: UserId.make("user-1") }),
				);
				expect(encoded).toBe('{"userId":"user-1"}');
				expect(decodePluginCatalogInvalidatedMessage(encoded)).toEqual<unknown>(
					objectContaining({ success: { userId: "user-1" } }),
				);
			}),
		testTimeout,
	);

	it("rejects invalid broadcast messages and excess fields", () => {
		for (const message of [
			"not-json",
			"{}",
			'{"userId":1}',
			'{"userId":"user-1","event":"catalog-invalidated"}',
		]) {
			expect(Result.isFailure(decodePluginCatalogInvalidatedMessage(message))).toBe(true);
		}
	});

	it("defines the authenticated home-view selection endpoint", () => {
		const endpoint = PluginsGroup.endpoints.setHomeView;

		expect(endpoint.method).toBe("PUT");
		expect(endpoint.path).toBe("/plugins/installations/:installationId/home-view");
		expect(endpoint.middlewares.size).toBeGreaterThan(0);
	});

	it("protects plugin management mutations", () => {
		for (const endpoint of [
			PluginsGroup.endpoints.install,
			PluginsGroup.endpoints.update,
			PluginsGroup.endpoints.uninstall,
			PluginsGroup.endpoints.setHomeView,
			PluginsGroup.endpoints.approveActivation,
			PluginsGroup.endpoints.declineActivation,
			PluginsGroup.endpoints.discardWorkspace,
		]) {
			expect(mutationPolicy(endpoint)).toBe("write");
		}
	});

	it("declares demo protection as an invocation failure", () => {
		expect(
			[...PluginsGroup.endpoints.invoke.error].some(
				(schema) =>
					schema.ast.annotations?.identifier ===
						DemoOperationProtected.ast.annotations?.identifier &&
					schema.ast.context?.annotations?.httpApiStatus === 403,
			),
		).toBe(true);
	});
});
