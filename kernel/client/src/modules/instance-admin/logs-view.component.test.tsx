import { describe, expect } from "bun:test";

import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect } from "effect";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";
import { ServerLogsView } from "#/modules/instance-admin/logs-view";
import type { InstanceAdminLogs } from "#/modules/instance-admin/service";

const activeFile = {
	size: 1_234,
	active: true,
	id: "active-log",
	name: "server.log",
	modifiedAt: "2026-09-30T12:00:00.000Z",
} satisfies InstanceAdminLogs["files"][number];

const compressedFile = {
	size: 5_678,
	active: false,
	id: "compressed-log",
	name: "server.log.1.gz",
	modifiedAt: "2026-09-29T12:00:00.000Z",
} satisfies InstanceAdminLogs["files"][number];

const logs = {
	files: [activeFile, compressedFile],
	pageInfo: { limit: 25, hasMore: false, nextCursor: null },
} satisfies InstanceAdminLogs;

describe("ServerLogsView", () => {
	it.live(
		"skips a repeated busy download without another request or error",
		() =>
			Effect.gen(function* () {
				const release = yield* Deferred.make<void>();
				let requests = 0;
				render(
					<ServerLogsView
						unauthorized={() => undefined}
						load={() => Effect.succeed(logs)}
						download={() => {
							requests += 1;
							return Deferred.await(release);
						}}
					/>,
					{ wrapper: testI18nWrapper() },
				);
				yield* Effect.promise(() => screen.findByText("server.log"));
				const download = screen.getByRole<HTMLButtonElement>("button", {
					name: "Download server.log",
				});
				act(() => {
					fireEvent.click(download);
					fireEvent.click(download);
				});
				yield* Effect.promise(() => screen.findByText("Downloading…"));
				const refresh = screen.getByRole<HTMLButtonElement>("button", { name: "Refresh" });
				const downloadAll = screen.getByRole<HTMLButtonElement>("button", {
					name: "Download all logs",
				});
				expect(refresh.disabled).toBe(true);
				expect(downloadAll.disabled).toBe(true);
				expect(download.disabled).toBe(true);
				expect(requests).toBe(1);
				expect(screen.queryByRole("alert")).toBeNull();
				yield* Deferred.succeed(release, undefined);
				yield* Effect.promise(() => waitFor(() => expect(download.disabled).toBe(false)));
				expect(refresh.disabled).toBe(false);
				expect(downloadAll.disabled).toBe(false);
				expect(requests).toBe(1);
				expect(screen.queryByRole("alert")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"interrupts a download on unmount and ignores its late unauthorized result",
		() =>
			Effect.gen(function* () {
				let settle: undefined | (() => void);
				let interrupted = false;
				const calls: string[] = [];
				const view = render(
					<ServerLogsView
						load={() => Effect.succeed(logs)}
						unauthorized={() => {
							calls.push("unauthorized");
						}}
						download={() =>
							Effect.callback((resolve) => {
								settle = () =>
									resolve(
										Effect.fail(
											new AuthUnauthorized({ reason: { code: "admin-access-required" } }),
										),
									);
								return Effect.sync(() => {
									interrupted = true;
								});
							})
						}
					/>,
					{ wrapper: testI18nWrapper() },
				);
				yield* Effect.promise(() => screen.findByText("server.log"));
				fireEvent.click(screen.getByRole("button", { name: "Download server.log" }));
				yield* Effect.promise(() => waitFor(() => expect(settle).toBeDefined()));
				view.unmount();
				yield* Effect.promise(() => waitFor(() => expect(interrupted).toBe(true)));
				settle?.();
				yield* Effect.yieldNow;
				expect(calls).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"loads and appends the next server-side page",
		() =>
			Effect.gen(function* () {
				const user = userEvent.setup();
				const requests: Array<{ readonly limit: number; readonly after: string | undefined }> = [];
				render(
					<ServerLogsView
						download={() => Effect.void}
						unauthorized={() => undefined}
						load={(after, limit) => {
							requests.push({ after, limit });
							return Effect.succeed(
								after === undefined
									? {
											files: [activeFile],
											pageInfo: { limit, hasMore: true, nextCursor: "cursor-1" },
										}
									: {
											files: [compressedFile],
											pageInfo: { limit, hasMore: false, nextCursor: null },
										},
							);
						}}
					/>,
					{ wrapper: testI18nWrapper() },
				);

				yield* Effect.promise(() => screen.findByText("server.log"));
				yield* Effect.promise(() =>
					user.click(screen.getByRole("button", { name: "Load more logs" })),
				);
				yield* Effect.promise(() => screen.findByText("server.log.1.gz"));

				expect(requests).toEqual([
					{ limit: 25, after: undefined },
					{ limit: 25, after: "cursor-1" },
				]);
				expect(screen.getByText("server.log")).toBeTruthy();
				expect(screen.queryByRole("button", { name: "Load more logs" })).toBeNull();
			}),
		testTimeout,
	);
});
