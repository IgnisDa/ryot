import { describe, expect } from "bun:test";

import type { IngestionIssue } from "@ryot-io/contract/modules/imports/ingestion";
import { ImportRequestError } from "@ryot-io/contract/modules/imports/schemas";
import { ImportRunId, PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import {
	importRunRecipe,
	type ImportRunSummary,
	manualImportRunsRecipe,
} from "@ryot-io/ryotql-recipes/import-runs";
import { bindRecipe, bindTestRequest, rowsResult } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime, Result } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { type AuthenticatedApiOverrides, KernelApiTestLayer } from "#/api/ports.test-layer";
import { FileDownloads } from "#/modules/downloads/file";
import { testMessage, testMessageCatalog } from "#/modules/i18n/provider.test-support";
import {
	ImportsLoadError,
	type ImportSourceItem,
	type ImportsService,
} from "#/modules/imports/service";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import { getRouter } from "#/router";
import {
	catalog,
	ClientPageSessionsRouteStubs,
	DeviceRouteStubs,
	i18n,
	ImportsRouteStubs,
	InstanceAdminRouteStubs,
	IntegrationRouteStubs,
	makeAuthStub,
	makeImportsStub,
	makePublicApiStub,
	makeRouteApiStubs,
	ManagedAssetRouteStubs,
	NotificationChannelRouteStubs,
	OAuthRouteStubs,
	pluginMessages,
	ProviderAddRouteStubs,
	ServerStub,
	StorageStubLayer,
	theme,
} from "#/routes/-route-fixtures";

const LIMIT = 20;

const AuthStub = makeAuthStub();

const described = (label: string) => ({ label, description: label });

const alphaSource: ImportSourceItem = {
	plan: null,
	isStartable: true,
	slug: "alpha-service",
	pluginScope: "system",
	workflowSlug: "import",
	readinessMetadata: null,
	missingPluginConfigKeys: [],
	requiredPluginConfigKeys: [],
	name: testMessage("Alpha Service"),
	pluginId: PluginId.make("plugin-b"),
	installationId: "other-installation",
	packageId: PluginPackageId.make("ryot/other"),
	readiness: { plan: null, ready: true, blockReasons: [] },
	description: testMessage("Import records from a Alpha Service CSV export"),
	exportHelp: {
		steps: [testMessage("Open the Alpha Service app"), testMessage("Export your records")],
	},
	reference: {
		slug: "alpha-service",
		owner: { kind: "plugin", pluginId: PluginId.make("plugin-b") },
	},
	inputSchema: {
		unknownKeys: "strict",
		fields: {
			uploadToken: {
				type: "string",
				...described("Alpha Service export"),
				validation: { minLength: 1, required: true },
				format: { kind: "upload", allowedFileExtensions: ["csv"] },
			},
		},
	},
};

const betaSource: ImportSourceItem = {
	plan: null,
	isStartable: true,
	slug: "beta-service",
	pluginScope: "system",
	workflowSlug: "import",
	readinessMetadata: null,
	missingPluginConfigKeys: [],
	requiredPluginConfigKeys: [],
	name: testMessage("Beta Service"),
	pluginId: PluginId.make("plugin-a"),
	installationId: "fixture-installation",
	packageId: PluginPackageId.make("ryot/fixture"),
	readiness: { plan: null, ready: true, blockReasons: [] },
	description: testMessage("Import entry history from a Beta Service profile"),
	reference: {
		slug: "beta-service",
		owner: { kind: "plugin", pluginId: PluginId.make("plugin-a") },
	},
	inputSchema: {
		unknownKeys: "strict",
		fields: {
			username: { type: "string", ...described("Username"), validation: { required: true } },
		},
	},
};

const outcomeSummary = (created: number, unsuccessful = 0): ImportRunSummary["summary"] => [
	{
		recordKind: "entry",
		unit: testMessage("Records"),
		counts: { created, updated: 0, skipped: 0, unsuccessful, unchanged: 0 },
	},
];

const makeRun = (overrides: Partial<ImportRunSummary> = {}) => ({
	activities: [],
	blockReasons: [],
	inputSummary: {},
	expiryReason: null,
	blockDeadline: null,
	failureReason: null,
	status: "completed",
	integrationId: null,
	source: "alpha-service",
	summary: outcomeSummary(12),
	id: ImportRunId.make("run_1"),
	createdAt: "2026-08-23T11:00:00.000Z",
	updatedAt: "2026-08-23T11:05:00.000Z",
	startedAt: "2026-08-23T11:00:10.000Z",
	finishedAt: "2026-08-23T11:05:00.000Z",
	pluginInstallationId: "other-installation",
	...overrides,
});

const decodeRuns = (runs: readonly unknown[], hasMore = false) =>
	Result.getOrThrow(
		bindRecipe(manualImportRunsRecipe, { limit: LIMIT }).decode({
			data: {
				importRuns: rowsResult(runs, {
					hasMore,
					limit: LIMIT,
					nextCursor: hasMore ? "next" : null,
				}),
			},
		}),
	);

const decodeRun = (runs: readonly unknown[]) =>
	Result.getOrThrow(
		bindRecipe(importRunRecipe, { runId: "run_1" }).decode({
			data: { run: rowsResult(runs, { limit: 2, hasMore: false, nextCursor: null }) },
		}),
	);

const makeImportSourceQueries = (
	sources: null | readonly ImportSourceItem[] | (() => null | readonly ImportSourceItem[]),
	issues: readonly IngestionIssue[],
	requests: (string | undefined)[] = [],
) =>
	({
		execute: (_scope, request) => {
			if ("issues" in bindTestRequest(request.payload).queries) {
				const output = bindTestRequest(request.payload).queries.issues.output;
				if (output.type !== "rows") {
					return Effect.die("Expected issue rows");
				}
				const offset = output.pagination.after === undefined ? 0 : 25;
				const page = issues.slice(offset, offset + output.pagination.limit);
				const hasMore = offset + page.length < issues.length;
				return Effect.succeed({
					data: {
						issues: {
							type: "rows" as const,
							items: page.map((data) => ({ data, id: data.id, runId: "run_1" })),
							pageInfo: {
								hasMore,
								limit: output.pagination.limit,
								nextCursor: hasMore ? "next-issues" : null,
							},
						},
					},
				});
			}
			if (!("sources" in bindTestRequest(request.payload).queries)) {
				return Effect.die("Unexpected RyotQL document");
			}
			const output = bindTestRequest(request.payload).queries.sources.output;
			if (output.type !== "rows") {
				return Effect.die("Expected source rows");
			}
			requests.push(output.pagination.after);
			const current = typeof sources === "function" ? sources() : sources;
			const offset = output.pagination.after === undefined ? 0 : 100;
			const page = current?.slice(offset, offset + 100);
			const hasMore = current !== null && offset + 100 < current.length;
			return page === undefined
				? Effect.fail(new AuthenticatedApiError({ cause: new Error("down") }))
				: Effect.succeed({
						data: {
							sources: {
								type: "rows" as const,
								pageInfo: { hasMore, limit: 100, nextCursor: hasMore ? "next" : null },
								items: page.map((source, index) =>
									Object.assign({}, source, {
										id: `source-${index}`,
										exportHelp: source.exportHelp ?? null,
									}),
								),
							},
						},
					});
		},
	}) satisfies AuthenticatedApiOverrides["ryotql"];

const startFailure = (reason: ImportRequestError["reason"]) =>
	new AuthenticatedApiError({ cause: new ImportRequestError({ reason }) });

const mountView = (
	initialEntry: string,
	importsApi: AuthenticatedApiOverrides["imports"] = {},
	imports: Layer.Layer<ImportsService> = ImportsRouteStubs,
	sources: null | readonly ImportSourceItem[] | (() => null | readonly ImportSourceItem[]) = [
		alphaSource,
	],
	issues: readonly IngestionIssue[] = [],
	requests: (string | undefined)[] = [],
) => {
	const events = makePluginCatalogEventsTestLayer();
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			ProviderAddRouteStubs,
			IntegrationRouteStubs,
			NotificationChannelRouteStubs,
			NotificationChannelRouteStubs,
			AuthStub,
			InstanceAdminRouteStubs,
			ServerStub,
			ManagedAssetRouteStubs,
			makePublicApiStub(),
			KernelApiTestLayer,
			Layer.succeed(FileDownloads, { download: () => Effect.void }),
			ClientPageSessionsRouteStubs,
			events.layer,
			makePluginCatalog(catalog),
			DeviceRouteStubs,
			makeRouteApiStubs({
				imports: importsApi,
				ryotql: makeImportSourceQueries(sources, issues, requests),
				plugins: pluginMessages(
					testMessageCatalog(
						"Alpha Service",
						"Import records from a Alpha Service CSV export",
						"Open the Alpha Service app",
						"Export your records",
						"Beta Service",
						"Import entry history from a Beta Service profile",
						"Gamma Service",
						"Import entry history from Gamma Service",
						...Array.from({ length: 100 }, (_, index) => `A ${index}`),
					),
				),
			}),
			pluginBridgeServicesTestLayer,
			imports,
		).pipe(Layer.provideMerge(OAuthRouteStubs), Layer.provideMerge(StorageStubLayer)),
	);
	const router = getRouter(
		{ i18n, theme, runtime, backInterceptors: createBackInterceptors() },
		createMemoryHistory({ initialEntries: [initialEntry] }),
	);
	const view = render(<RouterProvider router={router} />);
	return { ...view, router, events };
};

describe("import data list", () => {
	it.live(
		"derives a later-page source locally and preserves input through catalog refresh recovery",
		() =>
			Effect.gen(function* () {
				const requests: (string | undefined)[] = [];
				const conditional: ImportSourceItem = {
					...betaSource,
					plan: {
						selections: {
							collector: { field: "remote", cases: { true: "remote", false: "local" } },
						},
					},
					inputSchema: {
						unknownKeys: "strict",
						fields: {
							...betaSource.inputSchema.fields,
							remote: { type: "boolean", ...described("Use remote"), defaultValue: false },
						},
					},
					readinessMetadata: {
						oauthProviders: [],
						availableConfigKeys: [],
						workflows: [{ slug: "import", scriptSlug: "root" }],
						scripts: [
							{
								slug: "root",
								capabilities: [],
								oauthConnectionFields: [],
								optionalPluginConfigKeys: [],
								requiredPluginConfigKeys: [],
								executableDependencies: [
									{
										slug: "remote",
										kind: "operation",
										selection: { key: "remote", id: "collector", stage: "settings" },
									},
									{
										slug: "local",
										kind: "operation",
										selection: { key: "local", id: "collector", stage: "settings" },
									},
								],
							},
							{
								slug: "remote",
								capabilities: [],
								oauthConnectionFields: [],
								executableDependencies: [],
								optionalPluginConfigKeys: [],
								requiredPluginConfigKeys: ["TOKEN"],
							},
							{
								slug: "local",
								capabilities: [],
								oauthConnectionFields: [],
								executableDependencies: [],
								optionalPluginConfigKeys: [],
								requiredPluginConfigKeys: [],
							},
						],
					},
				};
				const catalogSources = [
					...Array.from({ length: 100 }, (_, index) => ({
						...alphaSource,
						name: testMessage(`A ${index}`),
						slug: index === 0 ? betaSource.slug : `source-${index}`,
						reference: {
							...alphaSource.reference,
							slug: index === 0 ? betaSource.slug : `source-${index}`,
						},
					})),
					conditional,
				];
				let current: null | readonly ImportSourceItem[] = catalogSources;
				const view = mountView(
					"/settings/import-data?start=true",
					{},
					makeImportsStub({ loadRuns: () => Effect.succeed(decodeRuns([])) }),
					() => current,
					[],
					requests,
				);
				yield* Effect.promise(() => waitFor(() => expect(requests).toEqual([undefined, "next"])));
				const dialog = yield* Effect.promise(() =>
					screen.findByRole("dialog", { name: "Start an import" }),
				);
				fireEvent.change(
					yield* Effect.promise(() => within(dialog).findByLabelText("Search services")),
					{ target: { value: "Beta" } },
				);
				fireEvent.click(
					yield* Effect.promise(() =>
						within(dialog).findByRole("button", { name: "Import from Beta Service" }),
					),
				);
				const username = yield* Effect.promise(() =>
					screen.findByRole<HTMLInputElement>("textbox", { name: "Username" }),
				);
				for (const value of ["a", "ab", "someone"]) {
					fireEvent.change(username, { target: { value } });
				}
				fireEvent.click(screen.getByLabelText("Use remote"));
				expect(screen.getByText("Your server administrator needs to set TOKEN.")).not.toBeNull();
				expect(requests).toEqual([undefined, "next"]);
				fireEvent.click(screen.getByRole("button", { name: "Continue" }));
				const start = yield* Effect.promise(() =>
					screen.findByRole<HTMLButtonElement>("button", { name: "Start import" }),
				);
				expect(start.disabled).toBe(true);
				current = catalogSources.map((source) =>
					source === conditional && conditional.readinessMetadata !== null
						? {
								...conditional,
								readinessMetadata: {
									...conditional.readinessMetadata,
									availableConfigKeys: ["TOKEN"],
								},
							}
						: source,
				);
				fireEvent.click(screen.getByRole("button", { name: "Check setup again" }));
				yield* Effect.promise(() => waitFor(() => expect(start.disabled).toBe(false)));
				expect(requests).toHaveLength(4);
				current = [];
				act(() => view.events.send());
				yield* Effect.promise(() => screen.findByText("This source is no longer available."));
				expect(start.disabled).toBe(true);
				fireEvent.click(screen.getByRole("button", { name: "Back" }));
				expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Username" }).value).toBe(
					"someone",
				);
				current = null;
				fireEvent.click(screen.getByRole("button", { name: "Check setup again" }));
				yield* Effect.promise(() => screen.findByText("Couldn't check setup."));
				expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Username" }).value).toBe(
					"someone",
				);
				current = catalogSources;
				fireEvent.click(screen.getByRole("button", { name: "Try again" }));
				yield* Effect.promise(() =>
					screen.findByText("Your server administrator needs to set TOKEN."),
				);
				expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Username" }).value).toBe(
					"someone",
				);
			}),
		testTimeout,
	);

	it.live(
		"starts an import and refreshes the active expanded list query",
		() =>
			Effect.gen(function* () {
				const started: Record<string, unknown>[] = [];
				const afters: (string | undefined)[] = [];
				const view = mountView(
					"/settings/import-data",
					{
						createRun: (_scope, request) => {
							started.push(request.payload);
							return Effect.succeed({ id: "run_1" });
						},
					},
					makeImportsStub({
						loadRuns: (_client, after) => {
							afters.push(after);
							return Effect.succeed(
								decodeRuns(
									afters.length < 3
										? [makeRun()]
										: [
												makeRun({
													source: "beta-service",
													pluginInstallationId: "fixture-installation",
												}),
											],
									afters.length === 1,
								),
							);
						},
					}),
					[alphaSource, betaSource],
				);

				yield* Effect.promise(() =>
					screen.findByRole("link", { name: /Open the Alpha Service import from/ }),
				);
				fireEvent.click(screen.getByRole("button", { name: "Show older imports" }));
				yield* Effect.promise(() => waitFor(() => expect(afters).toEqual([undefined, "next"])));
				fireEvent.click(screen.getByRole("button", { name: "Start an import" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.search.start).toBe(true)),
				);
				const dialog = yield* Effect.promise(() =>
					screen.findByRole("dialog", { name: "Start an import" }),
				);

				fireEvent.change(within(dialog).getByLabelText("Search services"), {
					target: { value: "beta service" },
				});
				expect(
					within(dialog).queryByRole("button", { name: "Import from Alpha Service" }),
				).toBeNull();

				fireEvent.click(within(dialog).getByRole("button", { name: "Import from Beta Service" }));
				fireEvent.change(yield* Effect.promise(() => screen.findByLabelText("Username")), {
					target: { value: "someone" },
				});
				fireEvent.click(screen.getByRole("button", { name: "Continue" }));

				yield* Effect.promise(() => screen.findByText("someone"));
				fireEvent.click(screen.getByRole("button", { name: "Start import" }));

				yield* Effect.promise(() => waitFor(() => expect(started).toHaveLength(1)));
				expect(started[0]).toEqual({ username: "someone", source: betaSource.reference });
				yield* Effect.promise(() =>
					screen.findByRole("link", { name: /Open the Beta Service import from/ }),
				);
				expect(afters).toEqual([undefined, "next", undefined]);
				expect(screen.queryByRole("dialog", { name: "Start an import" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"returns to the details step when the server rejects the input",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data",
					{
						createRun: () =>
							Effect.fail(startFailure({ field: "username", code: "invalid-input" })),
					},
					makeImportsStub({ loadRuns: () => Effect.succeed(decodeRuns([])) }),
					[betaSource],
				);

				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Start an import" })),
				);
				const dialog = yield* Effect.promise(() =>
					screen.findByRole("dialog", { name: "Start an import" }),
				);
				fireEvent.click(within(dialog).getByRole("button", { name: "Import from Beta Service" }));
				fireEvent.change(yield* Effect.promise(() => screen.findByLabelText("Username")), {
					target: { value: "someone" },
				});
				fireEvent.click(screen.getByRole("button", { name: "Continue" }));
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Start import" })),
				);

				yield* Effect.promise(() =>
					screen.findByText("Some of these details couldn't be used. Check them and try again."),
				);
				expect(screen.getByLabelText("Username")).not.toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"returns admission readiness reasons to setup without discarding selected settings",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data",
					{
						createRun: () =>
							Effect.fail(
								startFailure({
									source: "beta-service",
									code: "source-not-ready",
									blockReasons: [
										{ key: "CLIENT_ID", code: "configuration-required" },
										{ key: "account", code: "connection-required" },
									],
								}),
							),
					},
					makeImportsStub({ loadRuns: () => Effect.succeed(decodeRuns([])) }),
					[betaSource],
				);
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Start an import" })),
				);
				fireEvent.click(
					yield* Effect.promise(() =>
						screen.findByRole("button", { name: "Import from Beta Service" }),
					),
				);
				fireEvent.change(yield* Effect.promise(() => screen.findByLabelText("Username")), {
					target: { value: "someone" },
				});
				fireEvent.click(screen.getByRole("button", { name: "Continue" }));
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Start import" })),
				);
				yield* Effect.promise(() =>
					screen.findByText(
						"CLIENT_ID needs to be set first. One more setup step is also required.",
					),
				);
				expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Username" }).value).toBe(
					"someone",
				);
			}),
		testTimeout,
	);
});

describe("import run detail", () => {
	it.live(
		"pages attributed issues separately from the old failure count",
		() =>
			Effect.gen(function* () {
				const issues: IngestionIssue[] = Array.from({ length: 26 }, (_, index) => ({
					recordKind: "entry",
					id: `issue-${index}`,
					operationId: `write-${index}`,
					severity: index === 0 ? "warning" : "error",
					reason: { key: "part", code: "provider-unavailable" },
					attribution: {
						recordId: `row-${index}`,
						sourceLabel: `Entry ${index}`,
						sourceIdentifier: `source-${index}`,
					},
				}));
				mountView(
					"/settings/import-data/run_1",
					{},
					makeImportsStub({ loadRun: () => Effect.succeed(decodeRun([makeRun()])) }),
					[alphaSource],
					issues,
				);
				yield* Effect.promise(() => screen.findByText("Entry 0"));
				expect(screen.queryByText(/row-0|source-0|write-0/)).toBeNull();
				expect(screen.queryByText("Entry 25")).toBeNull();
				fireEvent.click(screen.getByRole("button", { name: "Show more issues" }));
				yield* Effect.promise(() => screen.findByText("Entry 25"));
				expect(screen.getAllByText("Entry 0")).toHaveLength(1);
				expect(screen.queryByRole("button", { name: "Show more issues" })).toBeNull();
			}),
		testTimeout,
	);
	it.live(
		"retries a failed detail loader through the route error state",
		() =>
			Effect.gen(function* () {
				let loads = 0;
				mountView(
					"/settings/import-data/run_1",
					{},
					makeImportsStub({
						loadRun: () => {
							loads += 1;
							return loads === 1
								? Effect.fail(new ImportsLoadError({ stage: "run", cause: new Error("down") }))
								: Effect.succeed(decodeRun([makeRun()]));
						},
					}),
				);

				yield* Effect.promise(() => screen.findByText("Couldn't load this import"));
				expect(loads).toBe(1);
				fireEvent.click(screen.getByRole("button", { name: "Try again" }));

				yield* Effect.promise(() =>
					screen.findByRole("heading", { level: 1, name: "Alpha Service" }),
				);
				expect(loads).toBe(3);
			}),
		testTimeout,
	);

	it.live(
		"downloads warning issues with no unsuccessful records and retries download errors",
		() =>
			Effect.gen(function* () {
				const downloads: string[] = [];
				mountView(
					"/settings/import-data/run_1",
					{
						createFailuresDownloadTicket: (_scope, { params: { runId } }) => {
							downloads.push(runId);
							return downloads.length === 1
								? Effect.fail(new AuthenticatedApiError({ cause: 500 }))
								: Effect.succeed({ url: "imports/issues" });
						},
					},
					makeImportsStub({ loadRun: () => Effect.succeed(decodeRun([makeRun()])) }),
					[alphaSource],
					[
						{
							id: "issue-1",
							attribution: null,
							severity: "warning",
							recordKind: "entry",
							operationId: "write-1",
							reason: { key: null, code: "provider-unavailable" },
						},
					],
				);

				const downloadButton = yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Download issues" }),
				);
				fireEvent.click(downloadButton);
				yield* Effect.promise(() => screen.findByRole("alert"));
				expect(screen.getByRole("alert").textContent).toBe(
					"Couldn't download these issues. Try again.",
				);

				fireEvent.click(screen.getByRole("button", { name: "Download issues" }));
				yield* Effect.promise(() => waitFor(() => expect(downloads).toEqual(["run_1", "run_1"])));
				expect(screen.queryByRole("alert")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"returns to the list after a confirmed delete",
		() =>
			Effect.gen(function* () {
				const deleted: string[] = [];
				const view = mountView(
					"/settings/import-data/run_1",
					{
						deleteRun: (_scope, request) => {
							deleted.push(request.params.runId);
							return Effect.succeed({ id: request.params.runId });
						},
					},
					makeImportsStub({
						loadRuns: () => Effect.succeed(decodeRuns([])),
						loadRun: () => Effect.succeed(decodeRun([makeRun()])),
					}),
				);

				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Import actions" })),
				);
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Delete record" })),
				);
				const dialog = yield* Effect.promise(() => screen.findByRole("alertdialog"));
				expect(
					within(dialog).getByText(/Everything it added stays in your library/),
				).not.toBeNull();
				fireEvent.click(within(dialog).getByRole("button", { name: "Delete record" }));

				yield* Effect.promise(() => waitFor(() => expect(deleted).toEqual(["run_1"])));
				yield* Effect.promise(() =>
					waitFor(() => expect(view.router.state.location.pathname).toBe("/settings/import-data")),
				);
			}),
		testTimeout,
	);

	it.live(
		"keeps a blocked delivery cancelable with its fixed setup deadline",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data/run_1",
					{},
					makeImportsStub({
						loadRun: () =>
							Effect.succeed(
								decodeRun([
									makeRun({
										finishedAt: null,
										status: "blocked",
										blockDeadline: "2026-08-30T11:00:00.000Z",
										blockReasons: [{ key: "CLIENT_ID", code: "configuration-required" }],
									}),
								]),
							),
					}),
				);
				yield* Effect.promise(() => screen.findByText("CLIENT_ID needs to be set first."));
				expect(screen.getByText(/^Finish setup by /)).not.toBeNull();
				fireEvent.click(screen.getByRole("button", { name: "Import actions" }));
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Cancel import" })),
				);
				const dialog = yield* Effect.promise(() => screen.findByRole("alertdialog"));
				expect(
					within(dialog).getByRole("textbox", { name: 'Type "Cancel this import" to confirm' }),
				).not.toBeNull();
				expect(screen.queryByRole("menuitem", { name: "Delete record" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"treats expiry as terminal and offers report deletion instead of cancellation",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data/run_1",
					{},
					makeImportsStub({
						loadRun: () =>
							Effect.succeed(
								decodeRun([
									makeRun({
										summary: [],
										status: "expired",
										expiryReason: "setup-deadline-expired",
									}),
								]),
							),
					}),
				);
				yield* Effect.promise(() => screen.findByText(/Fix setup, then send the data again/));
				expect(screen.getByText("Nothing was added or updated.")).not.toBeNull();
				fireEvent.click(screen.getByRole("button", { name: "Import actions" }));
				yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Delete record" }));
				expect(screen.queryByRole("menuitem", { name: "Cancel import" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"uses the route not-found state for a run that no longer exists",
		() =>
			Effect.gen(function* () {
				let loads = 0;
				mountView(
					"/settings/import-data/run_1",
					{},
					makeImportsStub({
						loadRun: () => {
							loads += 1;
							return Effect.succeed(decodeRun([]));
						},
					}),
				);

				yield* Effect.promise(() => screen.findByText("Import not found"));
				expect(loads).toBe(1);
				expect(screen.queryByRole("button", { name: "Import actions" })).toBeNull();
			}),
		testTimeout,
	);
});
