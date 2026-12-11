import { afterEach, expect } from "bun:test";

import { RyotProvider } from "@ryot-io/plugin-client-sdk/react";
import { createTestRyotClock } from "@ryot-io/plugin-client-sdk/testing";
import { bindTestRequest, rowsResponse } from "@ryot-io/ryotql-recipes/test-utils";
import { MAX_ROOT_PAGE_SIZE } from "@ryot-io/ryotql/validator";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import type { ReactNode } from "react";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { PluginSourceFile, PluginSourceFiles } from "#/modules/plugins/management/source-view";

const wrapper = testI18nWrapper();
const files: Readonly<Record<string, null | string>> = {
	"assets/icon.png": null,
	"manifest/plugin.ts": "export default {\n\tname: 1,\n};\n",
	...Object.fromEntries(
		Array.from({ length: MAX_ROOT_PAGE_SIZE }, (_, index) => [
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
			expect(listedPaths(list)).toEqual(paths.slice(0, MAX_ROOT_PAGE_SIZE));
			fireEvent.click(screen.getByRole("button", { name: "Load more" }));
			yield* Effect.promise(() => waitFor(() => expect(listedPaths(list)).toEqual(paths)));
			expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "manifest/plugin.ts" }));
			expect(opened).toEqual(["manifest/plugin.ts"]);
			expect(requests).toEqual([
				{ pluginId: "draft-plugin", files: { limit: MAX_ROOT_PAGE_SIZE } },
				{
					pluginId: "draft-plugin",
					files: { limit: MAX_ROOT_PAGE_SIZE, after: `${MAX_ROOT_PAGE_SIZE}` },
				},
			]);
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
