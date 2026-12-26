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
import { PluginSourceFiles } from "#/modules/plugins/management/source-view";

const wrapper = testI18nWrapper();
const PAGE_SIZE = 100;
const files: Readonly<Record<string, null | string>> = {
	"assets/icon.png": null,
	"manifest/plugin.ts": "export default {\n\tname: 1,\n};\n",
	...Object.fromEntries(
		Array.from({ length: PAGE_SIZE }, (_, index) => [
			`shared/file-${String(index).padStart(3, "0")}.ts`,
			"",
		]),
	),
};
const paths = Object.keys(files);

const clocks: ReturnType<typeof createTestRyotClock>[] = [];
afterEach(() => Promise.all(clocks.splice(0).map((clock) => clock.dispose())));

const renderSource = (children: ReactNode) => {
	const requests: unknown[] = [];
	const clock = createTestRyotClock({
		query: (request) => {
			requests.push({ ...request.arguments, ...request.pages });
			const queries = bindTestRequest(request).queries;
			if ("files" in queries) {
				const limit = request.pages?.["files"]?.limit ?? 0;
				const start = Number(request.pages?.["files"]?.after ?? 0);
				const end = start + limit;
				return Effect.succeed(
					rowsResponse(
						"files",
						paths.slice(start, end).map((path) => ({ path, isText: files[path] !== null })),
						{
							limit,
							hasMore: end < paths.length,
							nextCursor: end < paths.length ? `${end}` : null,
						},
					),
				);
			}
			const path = request.arguments?.["path"];
			const text = typeof path === "string" ? files[path] : undefined;
			return Effect.succeed(
				rowsResponse("file", text === undefined ? [] : [{ path, text }], {
					limit: 1,
					hasMore: false,
					nextCursor: null,
				}),
			);
		},
	});
	clocks.push(clock);
	render(<RyotProvider runtime={clock.runtime}>{children}</RyotProvider>, { wrapper });
	return requests;
};

const listedPaths = (list: HTMLElement) =>
	Array.from(list.querySelectorAll("li"), (item) => item.textContent.trim());

it.live(
	"lists a workspace's files in order a page at a time and opens the chosen one",
	() =>
		Effect.gen(function* () {
			const opened: string[] = [];
			const requests = renderSource(
				<PluginSourceFiles pluginId="draft-plugin" onOpen={(path) => opened.push(path)} />,
			);
			const list = yield* Effect.promise(() => screen.findByRole("list", { name: "Files" }));
			expect(listedPaths(list)).toEqual(paths.slice(0, PAGE_SIZE));
			fireEvent.click(screen.getByRole("button", { name: "Load more" }));
			yield* Effect.promise(() => waitFor(() => expect(listedPaths(list)).toEqual(paths)));
			expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "manifest/plugin.ts" }));
			expect(opened).toEqual(["manifest/plugin.ts"]);
			expect(requests).toEqual([
				{ pluginId: "draft-plugin", files: { limit: PAGE_SIZE } },
				{ pluginId: "draft-plugin", files: { limit: PAGE_SIZE, after: `${PAGE_SIZE}` } },
			]);
		}),
	testTimeout,
);
