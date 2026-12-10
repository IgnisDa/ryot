import { expect, it } from "bun:test";

import { Result } from "effect";

import { pluginInstallationsRecipe } from "./plugin-installations";
import { bindRecipe, requireRowsQuery, rowsResponse } from "./test-utils";

it("keeps quarantined ownership, workspace association, and initialization separate in management", () => {
	const privateInstallation = {
		config: {},
		sortOrder: 0,
		scope: "user",
		icon: "puzzle",
		isHidden: true,
		version: "1.0.0",
		needsUpdate: false,
		isInitialized: false,
		configuredSecrets: [],
		health: "incompatible",
		packageId: "ryot/fixture",
		pluginId: "private-owner",
		contentHash: "private-source",
		activationId: "private-activation",
		activeRevisionId: "private-revision",
		installationId: "private-installation",
		incompatibilityReason: "package-identity-conflict",
		name: { key: "test.shared", namespace: "plugin-1" },
		configSchema: { fields: {}, unknownKeys: "strict" },
		healthReason: "A system package claims this identity",
		description: { namespace: "plugin-1", key: "test.shared-display-metadata" },
		homeSavedView: { kind: "plugin", slug: "all-items", pluginId: "private-owner" },
	};
	const systemInstallation = {
		...privateInstallation,
		health: "ready",
		isHidden: false,
		scope: "system",
		healthReason: null,
		homeSavedView: null,
		isInitialized: true,
		pluginId: "system-owner",
		incompatibilityReason: null,
		contentHash: "system-source",
		activationId: "system-activation",
		activeRevisionId: "system-revision",
		installationId: "system-installation",
	};
	const recipe = bindRecipe(pluginInstallationsRecipe, { limit: 4, after: "cursor" });
	const query = requireRowsQuery(recipe.document.queries.installations);
	expect(query.where).toMatchObject({
		predicates: [
			{ left: { field: "status" }, right: { value: "active" } },
			{ type: "isNotNull", expr: { field: "activeRevisionId" } },
		],
	});
	const pageInfo = { limit: 4, hasMore: false, nextCursor: null };
	expect(
		Result.getOrThrow(
			recipe.decode(
				rowsResponse("installations", [privateInstallation, systemInstallation], pageInfo),
			),
		),
	).toEqual<unknown>({ pageInfo, items: [privateInstallation, systemInstallation] });
});
