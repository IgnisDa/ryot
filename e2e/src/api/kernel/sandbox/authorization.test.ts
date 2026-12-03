import { objectContaining, stringContaining } from "@ryot-app/testing/matchers";
import { randomUuid } from "@ryot-app/testing/random";
import { Effect } from "effect";

import type { TestPluginScript } from "~/fixtures/kernel";
import {
	getApiClient,
	installTestPluginBundle,
	uninstallTestPlugin,
	userPreferencesSandboxSource,
} from "~/fixtures/kernel";
import { assert, describe, expect, it } from "~/support/effect-test";

describe("sandbox capability authorization", () => {
	it.live("denies user-only host functions to system cron scripts", () =>
		Effect.gen(function* () {
			const scriptSlug = `system-denied-${yield* randomUuid}`;
			const installed = yield* Effect.acquireRelease(
				installTestPluginBundle({
					scope: "system",
					files: {
						"backend/scripts/denied.sandbox.ts": userPreferencesSandboxSource({
							slug: scriptSlug,
							name: "System denied capability",
						}),
					},
					crons: [
						{
							scriptSlug,
							schedule: { cron: "0 0 * * *" },
							slug: "system-denied-capability",
							description: "Verifies system capability denial",
						},
					],
					scripts: [
						{
							slug: scriptSlug,
							kind: "operation",
							requiredPluginConfigKeys: [],
							name: "System denied capability",
							capabilities: ["getUserPreferences"],
							entry: "backend/scripts/denied.sandbox.ts",
						} satisfies TestPluginScript & { entry: string },
					],
				}),
				uninstallTestPlugin,
			);

			const result = yield* getApiClient().adminCall((c) =>
				c.testSupport.triggerPluginCron({
					payload: { pluginId: installed.pluginId, cronSlug: "system-denied-capability" },
				}),
			);
			assert(result.status === "failed", "Expected denied capability cron to fail");
			expect(result.result).toEqual<unknown>(
				objectContaining({
					status: "completed",
					error: objectContaining({
						phase: "execute",
						message: stringContaining("getUserPreferences"),
					}),
				}),
			);
		}),
	);
});
