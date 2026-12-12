import { expect } from "bun:test";

import { compilerPlatformLayer } from "@ryot-io/vite-compiler/platform";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { generateClientSdkReference } from "./sdk-reference";

it.layer(compilerPlatformLayer)("SDK authoring reference", (test) => {
	test.effect(
		"generates deterministic public exports, type-only exports and props without internal paths",
		() =>
			Effect.gen(function* () {
				const topics = yield* generateClientSdkReference();
				const names = topics.map(({ topic }) => topic);
				const reference = topics.map(({ content }) => content).join("\n");
				expect(names[0]).toBe("client-sdk");
				expect(topics[0]?.content).toContain("plugins/screens");
				expect(topics[0]?.content).toContain("## Supported author imports");
				expect(names).toContain("@ryot-io/plugin-client-sdk/react");
				expect(reference).toContain("createRyotQuery:");
				const ratingScale = reference.split("\n").find((line) => line.startsWith("RatingScale:"));
				for (const value of ["hundred", "ten", "five", "three-point"]) {
					expect(ratingScale).toContain(`"${value}"`);
				}
				expect(ratingScale).not.toContain("Literals<");
				expect(reference).toContain("data: {");
				expect(reference).toContain("execute: <Success>(");
				expect(names).toContain("@ryot-io/plugin-ui-sdk/charts");
				expect(reference).toContain("MetricGrid:");
				expect(reference).toContain('variant: "tiles" | "panel" | "plain"');
				expect(reference).toContain("QueryStatusProps:");
				expect(reference).toContain("\nonRetry: () => void;");
				expect(reference).toContain(
					"/**\n * Publishes the active screen's title: a message the host renders, or user-authored text.\n */\nusePluginTitle: (",
				);
				expect(reference).toContain(
					"/**\n * A message from the document's own catalogs or user-authored text; the host shows it too.\n */\ntitle: ",
				);
				expect(reference).not.toContain("__@queryTypeId@");
				for (const path of ["bootstrap", "runtime", "testing", "schedule"]) {
					expect(names).not.toContain(`@ryot-io/plugin-client-sdk/${path}`);
				}
				expect(names).not.toContain("motion/react");
				expect(reference).not.toContain("/__ryot_sdk_reference__");
				expect(reference).not.toContain(Bun.fileURLToPath(new URL("../../..", import.meta.url)));
				expect(reference).not.toContain("../Users/");
				expect(reference).not.toContain("../home/");
				expect(yield* generateClientSdkReference()).toEqual(topics);
			}),
		{ timeout: 180_000 },
	);
});
