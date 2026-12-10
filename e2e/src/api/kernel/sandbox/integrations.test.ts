import { pluginPackageSegments } from "@ryot-io/contract/schema/brands";
import { objectContaining } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	createIntegration,
	deleteIntegration,
	getApiClient,
	installTestPluginBundle,
	integrationReadOperationSandboxSource,
	pushProviderAutomationSandboxSource,
	pushProviderAutomationScript,
	uninstallTestPlugin,
} from "~/fixtures/kernel";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import { assertTaggedError } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

describe("sandbox integration reads", () => {
	it.live("resolves current integration from trusted scope and filters integrations", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const providerSlug = `integration-read-provider-${yield* randomUuid}`;
			const operationEntry = "backend/scripts/integration-read.sandbox.ts";
			const pushEntry = "backend/automations/push.sandbox.ts";
			const pushScript = pushProviderAutomationScript({
				slug: "push",
				name: "Integration read push",
			});
			const plugin = yield* Effect.acquireRelease(
				installTestPluginBundle({
					client,
					scripts: [
						{
							slug: "read",
							kind: "operation",
							entry: operationEntry,
							name: "Integration read",
							requiredPluginConfigKeys: [],
							capabilities: ["getCurrentIntegration", "listIntegrations"],
						},
						{ ...pushScript, entry: pushEntry },
					],
					files: {
						[operationEntry]: integrationReadOperationSandboxSource({
							providerSlug,
							slug: "read",
							name: "Integration read",
							public: {
								auth: "integration",
								title: "Fixture operation",
								description: "Reads integration scope",
								hints: { readOnly: true, idempotent: true, destructive: false },
							},
						}),
						[pushEntry]: pushProviderAutomationSandboxSource({
							...pushScript,
							provider: {
								slug: providerSlug,
								name: manifestText("Integration read provider"),
								description: manifestText("Owns the integrations this operation reads"),
								settingsSchema: {
									unknownKeys: "strict",
									fields: {
										endpoint: {
											type: "string",
											description: "Provider URL",
											label: manifestText("Endpoint"),
										},
									},
								},
							},
						}),
					},
				}),
				uninstallTestPlugin,
			);
			const release = (integration: { readonly id: string }) =>
				deleteIntegration(client, integration.id).pipe(Effect.asVoid, Effect.orDie);
			const current = yield* Effect.acquireRelease(
				createIntegration(client, {
					providerSpecifics: { endpoint: "https://integration-read.example.com" },
					provider: { slug: providerSlug, owner: { kind: "plugin", pluginId: plugin.pluginId } },
				}),
				release,
			);
			yield* Effect.acquireRelease(
				createIntegration(client, {
					isDisabled: true,
					providerSpecifics: { endpoint: "https://integration-read.example.com" },
					provider: { slug: providerSlug, owner: { kind: "plugin", pluginId: plugin.pluginId } },
				}),
				release,
			);

			const { result } = yield* client.call((c) =>
				c.plugins.invoke({
					payload: { payload: { integrationId: current.id } },
					params: {
						...pluginPackageSegments(plugin.manifest.metadata.packageId),
						operationSlug: "read",
					},
				}),
			);

			expect(result).toEqual<unknown>({
				current: objectContaining({ id: current.id }),
				enabled: [objectContaining({ id: current.id })],
			});

			const unauthenticated = yield* getApiClient().call((c) =>
				c.plugins.invoke({
					payload: { payload: { integrationId: current.id } },
					params: {
						...pluginPackageSegments(plugin.manifest.metadata.packageId),
						operationSlug: "read",
					},
				}),
			);
			expect(unauthenticated.result).toEqual(result);

			const stale = yield* Effect.flip(
				getApiClient().call((c) =>
					c.plugins.invoke({
						payload: { contentHash: "stale-source-hash", payload: { integrationId: current.id } },
						params: {
							...pluginPackageSegments(plugin.manifest.metadata.packageId),
							operationSlug: "read",
						},
					}),
				),
			);
			assertTaggedError(stale, "PluginConflictError");
			expect(stale.reason.code).toBe("source-revision-stale");
		}),
	);
});
