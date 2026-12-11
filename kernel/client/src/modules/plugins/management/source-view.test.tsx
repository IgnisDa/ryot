import { afterEach, expect } from "bun:test";

import { RyotProvider } from "@ryot-io/plugin-client-sdk/react";
import { createTestRyotClock } from "@ryot-io/plugin-client-sdk/testing";
import { bindTestRequest, rowsResponse } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import type { ReactNode } from "react";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { PluginSourceFile, PluginSourceFiles } from "#/modules/plugins/management/source-view";

const wrapper = testI18nWrapper();
const pageInfo = { limit: 1000, hasMore: false, nextCursor: null };

const files: Readonly<Record<string, null | string>> = {
	"assets/icon.png": null,
	"manifest/plugin.ts": "export default {\n\tname: 1,\n};\n",
};

const clocks: ReturnType<typeof createTestRyotClock>[] = [];
afterEach(() => Promise.all(clocks.splice(0).map((clock) => clock.dispose())));

const renderSource = (children: ReactNode) => {
	const requests: unknown[] = [];
	const clock = createTestRyotClock({
		query: (request) => {
			requests.push(request.arguments);
			const queries = bindTestRequest(request).queries;
			if ("files" in queries) {
				return Effect.succeed(
					rowsResponse(
						"files",
						Object.entries(files).map(([path, text]) => ({ path, isText: text !== null })),
						pageInfo,
					),
				);
			}
			const path = request.arguments?.["path"];
			const text = typeof path === "string" ? files[path] : undefined;
			return Effect.succeed(
				rowsResponse("file", text === undefined ? [] : [{ path, text }], { ...pageInfo, limit: 1 }),
			);
		},
	});
	clocks.push(clock);
	render(<RyotProvider runtime={clock.runtime}>{children}</RyotProvider>, { wrapper });
	return requests;
};

it.live(
	"lists a workspace's files in order and opens the chosen one",
	() =>
		Effect.gen(function* () {
			const opened: string[] = [];
			const requests = renderSource(
				<PluginSourceFiles pluginId="draft-plugin" onOpen={(path) => opened.push(path)} />,
			);
			const list = yield* Effect.promise(() => screen.findByRole("list", { name: "Files" }));
			expect(Array.from(list.querySelectorAll("li"), (item) => item.textContent.trim())).toEqual([
				"assets/icon.png",
				"manifest/plugin.ts",
			]);
			fireEvent.click(screen.getByRole("button", { name: "manifest/plugin.ts" }));
			expect(opened).toEqual(["manifest/plugin.ts"]);
			expect(requests).toEqual([{ pluginId: "draft-plugin" }]);
		}),
	testTimeout,
);

it.live(
	"numbers each line of a text file and returns to the file list",
	() =>
		Effect.gen(function* () {
			let back = 0;
			renderSource(
				<PluginSourceFile
					pluginId="draft-plugin"
					path="manifest/plugin.ts"
					onBack={() => {
						back += 1;
					}}
				/>,
			);
			const code = yield* Effect.promise(() =>
				waitFor(() => {
					const element = document.querySelector("code");
					expect(element).not.toBeNull();
					return element;
				}),
			);
			expect(code?.textContent).toBe("export default {\n\tname: 1,\n};");
			expect(document.querySelector("pre[aria-hidden='true']")?.textContent).toBe("1\n2\n3");
			expect(screen.getByRole("heading", { name: "manifest/plugin.ts" })).toBeDefined();
			fireEvent.click(screen.getByRole("button", { name: "All files" }));
			expect(back).toBe(1);
		}),
	testTimeout,
);

it.live(
	"says a file that isn't text can't be shown, and a missing file couldn't load",
	() =>
		Effect.gen(function* () {
			renderSource(
				<>
					<PluginSourceFile onBack={() => {}} path="assets/icon.png" pluginId="draft-plugin" />
					<PluginSourceFile onBack={() => {}} path="client/gone.tsx" pluginId="draft-plugin" />
				</>,
			);
			yield* Effect.promise(() => screen.findByText("Can't show this file."));
			yield* Effect.promise(() => screen.findByText("Couldn't load source. Try again."));
			expect(document.querySelector("code")).toBeNull();
		}),
	testTimeout,
);
