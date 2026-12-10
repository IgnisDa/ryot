import { describe, expect, it } from "bun:test";

import { HttpApi } from "effect/http-api";

import { AuthMiddleware } from "./auth-middleware";
import { AppContract } from "./contract";
import { MutationPolicy, mutationPolicy } from "./http-annotations";
import { UploadTransfersGroup } from "./modules/assets/contract";
import { CalendarSourcesGroup } from "./modules/calendar-sources/contract";
import { EntitiesGroup } from "./modules/entities/contract";
import { EntityUserDataGroup } from "./modules/entity-user-data/contract";
import { IntegrationsGroup } from "./modules/integrations/contract";
import { PluginsGroup } from "./modules/plugins/contract";
import { RelationshipsGroup } from "./modules/relationships/contract";
import { AdminRyotQLGroup, RyotQLGroup } from "./modules/ryotql/contract";

describe("mutation policy", () => {
	it("treats authenticated reads as read and other methods as write unless annotated", () => {
		expect(mutationPolicy(PluginsGroup.endpoints.messages)).toBe("read");
		expect(mutationPolicy(PluginsGroup.endpoints.install)).toBe("write");
		expect(mutationPolicy(EntitiesGroup.endpoints.saveEditor)).toBe("write");
		expect(mutationPolicy(EntitiesGroup.endpoints.create)).toBe("write");
		expect(mutationPolicy(RelationshipsGroup.endpoints.create)).toBe("write");
		expect(mutationPolicy(CalendarSourcesGroup.endpoints.setVisibility)).toBe("write");
		for (const endpoint of [
			EntityUserDataGroup.endpoints.clearEntityUserData,
			EntityUserDataGroup.endpoints.mergeEntityUserData,
		]) {
			expect(mutationPolicy(endpoint)).toBe("write");
		}
		expect(mutationPolicy(RyotQLGroup.endpoints.execute)).toBe("read");
		expect(mutationPolicy(EntitiesGroup.endpoints.requestEnrichment)).toBe("demo-write");
	});

	it("annotates only authenticated mutation endpoints", () => {
		HttpApi.reflect(AppContract, {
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
