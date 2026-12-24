import { column, document, eq, field, literal, rows, table } from "@ryot-io/ryotql";
import { pluginInstallationsRecipe } from "@ryot-io/ryotql-recipes/plugin-installations";
import { activeSignalSchemasRecipe } from "@ryot-io/ryotql-recipes/signal-schemas";
import { Effect } from "effect";

import {
	collectRyotQLRecipeItems,
	createTestAuthClient,
	createTestUser,
	executeRyotQL,
	getApiClient,
	listNotificationSubscriptions,
	makeSession,
	requireRows,
	requireRyotQLText,
	requireRyotQLValue,
	signInWithPassword,
} from "~/fixtures/kernel";
import { assert, describe, expect, it } from "~/support/effect-test";
import { startIsolatedApiServer } from "~/support/isolated-harness";

describe("GET /system/config", () => {
	it.live("reports deployment independently of Pro when switching servers", () =>
		Effect.gen(function* () {
			const { target } = yield* startIsolatedApiServer({
				label: "Cloud deployment",
				extraEnv: { SERVER_PRO_KEY: "", SERVER_DEPLOYMENT: "cloud" },
			});
			const selfHosted = yield* getApiClient().call((c) => c.system.config());
			expect(selfHosted.deployment).toBe("self-hosted");
			expect(selfHosted.entitlements).toContain("pro");
			const hosted = yield* getApiClient(target).call((c) => c.system.config());
			expect(hosted.deployment).toBe("cloud");
			expect(hosted.entitlements).not.toContain("pro");
		}),
	);
	it.live("returns correct auth defaults", () =>
		Effect.gen(function* () {
			const client = getApiClient();
			const data = yield* client.call((c) => c.system.config());
			expect(data.auth.oidcEnabled).toBe(false);
			expect(data.auth.signupAllowed).toBe(true);
			expect(data.auth.localAuthDisabled).toBe(false);
			expect(data.auth.oidcButtonLabel).toBeUndefined();
		}),
	);
});

describe("Email sign-up", () => {
	it.live(
		"bootstraps a new user with plugin state and default notification rules after sign-up",
		() =>
			Effect.gen(function* () {
				const { token, email, password } = yield* createTestUser();
				const client = makeSession(undefined, { Authorization: `Bearer ${token}` });
				const plugins = yield* collectRyotQLRecipeItems(
					client,
					pluginInstallationsRecipe,
					{},
					"installations",
				);
				expect(plugins.length).toBeGreaterThan(0);

				const [catalog, rules] = yield* Effect.all([
					collectRyotQLRecipeItems(client, activeSignalSchemasRecipe, {}, "signals"),
					listNotificationSubscriptions(client),
				]);
				expect(rules).toHaveLength(catalog.length);
				expect(rules.map((rule) => rule.signalSchemaSlug).sort()).toEqual(
					catalog.map((schema) => schema.slug).sort(),
				);
				expect(rules.every((rule) => rule.isActive)).toBe(true);

				const retrySignIn = yield* signInWithPassword(email, password);
				const retryToken = retrySignIn.token;
				expect(retryToken).toBeDefined();
				const mediaLibrary = table("entity", "mediaLibrary");
				const libraryResponse = yield* executeRyotQL(
					makeSession(undefined, { Authorization: `Bearer ${retryToken ?? token}` }),
					{
						source: {
							kind: "inline",
							document: document({
								libraries: rows(mediaLibrary, {
									where: eq(column(mediaLibrary, "entitySchemaSlug"), literal("media-library")),
									fields: [
										field("id", column(mediaLibrary, "id")),
										field("name", column(mediaLibrary, "name")),
										field("properties", column(mediaLibrary, "properties")),
									],
								}),
							}),
						},
					},
				);
				const libraries = requireRows(libraryResponse.data.libraries, "libraries");
				expect(libraries.items).toHaveLength(1);
				const libraryRow = libraries.items[0];
				assert(libraryRow);
				expect(requireRyotQLText(libraryRow, "name")).toBe("Media Library");
				expect(requireRyotQLValue(libraryRow, "properties")).toEqual({});
			}),
	);

	it.live("returns an error for a duplicate email sign-up", () =>
		Effect.gen(function* () {
			const { email } = yield* createTestUser();
			const { error } = yield* Effect.promise(() =>
				createTestAuthClient().signUp.email({ email, name: "Test User", password: "password123" }),
			);
			expect(error).toBeDefined();
		}),
	);
});
