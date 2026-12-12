import { expect } from "bun:test";

import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { truncateJsonResult } from "#platform/tool-result";

import { agentDocsTopics, readAgentDocs } from "./docs";

it.effect(
	"serves the execute guide, plugin docs topics and generated SDK topics in pages that fit the result budget",
	() =>
		Effect.gen(function* () {
			const names = agentDocsTopics.map(({ topic }) => topic);
			const sdk = names.indexOf("client-sdk");
			expect(names[0]).toBe("execute");
			for (const topic of ["plugins/with-agents", "plugins/manifest"]) {
				expect(names.indexOf(topic)).toBeGreaterThan(0);
				expect(names.indexOf(topic)).toBeLessThan(sdk);
			}
			expect(names.indexOf("@ryot-io/plugin-client-sdk/react")).toBeGreaterThan(sdk);
			expect(names.indexOf("@ryot-io/plugin-ui-sdk/charts")).toBeGreaterThan(sdk);
			let paginated = false;
			for (const { topic } of agentDocsTopics) {
				const first = yield* readAgentDocs(agentDocsTopics, topic);
				paginated ||= first.pages > 1;
				for (let page = 1; page <= first.pages; page += 1) {
					const read = yield* readAgentDocs(agentDocsTopics, topic, page);
					expect(truncateJsonResult(read).truncated).toBe(false);
				}
				const pages = first.pages;
				const beyond = yield* Effect.flip(readAgentDocs(agentDocsTopics, topic, pages + 1));
				expect(beyond.reason).toEqual(
					kernelMessage("error.agent-tools.docs-page-not-found", { topic, pages }),
				);
			}
			expect(paginated).toBe(true);
		}),
);
