import { describe, expect, it } from "bun:test";

import { HttpApi } from "effect/http-api";

import { AuthMiddleware } from "./auth-middleware";
import { RyotHttpApi } from "./contract";
import { MutationPolicy, mutationPolicy } from "./http-annotations";
import { UploadTransfersGroup } from "./modules/assets/contract";
import { EntitiesGroup } from "./modules/entities/contract";
import { IntegrationsGroup } from "./modules/integrations/contract";
import { PluginsGroup } from "./modules/plugins/contract";
import { AdminRyotQLGroup, RyotQLGroup } from "./modules/ryotql/contract";

describe("mutation policy", () => {
	it("treats authenticated reads as read and other methods as write unless annotated", () => {
		expect(mutationPolicy(PluginsGroup.endpoints.messages)).toBe("read");
		expect(mutationPolicy(PluginsGroup.endpoints.install)).toBe("write");
		expect(mutationPolicy(EntitiesGroup.endpoints.saveEditor)).toBe("write");
		expect(mutationPolicy(RyotQLGroup.endpoints.execute)).toBe("read");
		expect(mutationPolicy(EntitiesGroup.endpoints.requestEnrichment)).toBe("demo-write");
	});

	it("annotates only authenticated mutation endpoints", () => {
		HttpApi.reflect(RyotHttpApi, {
			onGroup: () => undefined,
			onEndpoint: ({ endpoint, middleware }) => {
				if (endpoint.annotations.mapUnsafe.has(MutationPolicy.key)) {
					expect(
						[...middleware].some(({ key }) => key === AuthMiddleware.key),
						endpoint.path,
					).toBe(true);
					expect(endpoint.method, endpoint.path).not.toBe("GET");
				}
			},
		});
		for (const endpoint of [
			AdminRyotQLGroup.endpoints.execute,
			IntegrationsGroup.endpoints.webhook,
			UploadTransfersGroup.endpoints.put,
		]) {
			expect(endpoint.annotations.mapUnsafe.has(MutationPolicy.key), endpoint.path).toBe(false);
		}
	});
});
