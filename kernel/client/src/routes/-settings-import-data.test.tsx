import { describe, expect } from "bun:test";

import type { IngestionIssue } from "@ryot-app/contract/modules/imports/ingestion";
import { ImportRequestError } from "@ryot-app/contract/modules/imports/schemas";
import { ImportRunId, PluginId, PluginPackageId } from "@ryot-app/contract/schema/brands";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import {
	importRunRecipe,
	type ImportRunSummary,
	manualImportRunsRecipe,
} from "@ryot-app/ryotql-recipes/import-runs";
import { bindRecipe, bindTestRequest, rowsResult } from "@ryot-app/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime, Result } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import type { ImportsApi } from "#/api/imports";
import { KernelApiTestLayer, makeImportsApi, makeRyotQLApi } from "#/api/ports.test-layer";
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
	CustomizeRouteStubs,
	DeviceRouteStubs,
	i18n,
	ImportsRouteStubs,
	InstanceAdminRouteStubs,
	IntegrationRouteStubs,
	makeAuthStub,
	makeImportsStub,
	makePublicApiStub,
	makeStorageStubLayer,
	makeUserSettingsStub,
	ManagedAssetRouteStubs,
	NavigationRouteStubs,
	NotificationChannelRouteStubs,
	OAuthRouteStubs,
	PagesApiRouteStubs,
	pluginMessages,
	ProviderAddRouteStubs,
	ServerStub,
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

const lockedSource: ImportSourceItem = {
	...betaSource,
	isStartable: false,
	slug: "gamma-service",
	exportHelp: undefined,
	name: testMessage("Gamma Service"),
	missingPluginConfigKeys: ["RYOT_FIXTURE_TOKEN"],
	reference: { ...betaSource.reference, slug: "gamma-service" },
	description: testMessage("Import entry history from Gamma Service"),
	readiness: {
		plan: null,
		ready: false,
		blockReasons: [{ key: "RYOT_FIXTURE_TOKEN", code: "configuration-required" }],
	},
	readinessMetadata: {
		oauthProviders: [],
		availableConfigKeys: [],
		workflows: [{ slug: "import", scriptSlug: "import" }],
		scripts: [
			{
				slug: "import",
				capabilities: [],
				oauthConnectionFields: [],
				executableDependencies: [],
				optionalPluginConfigKeys: [],
				requiredPluginConfigKeys: ["RYOT_FIXTURE_TOKEN"],
			},
		],
	},
};

const outcomeSummary = (created: number, unsuccessful = 0): ImportRunSummary["summary"] => [
	{
		unit: "records",
		recordKind: "entry",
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
	makeRyotQLApi({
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
	});

const startFailure = (reason: ImportRequestError["reason"]) =>
	new AuthenticatedApiError({ cause: new ImportRequestError({ reason }) });

const mountView = (
	initialEntry: string,
	importsApi: Layer.Layer<ImportsApi> = makeImportsApi(),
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
			pluginMessages(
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
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
			makeUserSettingsStub(),
			events.layer,
			makePluginCatalog(catalog),
			DeviceRouteStubs,
			NavigationRouteStubs,
			CustomizeRouteStubs,
			pluginBridgeServicesTestLayer,
			imports,
			importsApi,
			makeImportSourceQueries(sources, issues, requests),
		).pipe(
			Layer.provideMerge(OAuthRouteStubs),
			Layer.provideMerge(makeStorageStubLayer("fixture")),
		),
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
					makeImportsApi(),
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
				expect(screen.getByText("Set TOKEN on your server.")).not.toBeNull();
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
				yield* Effect.promise(() => screen.findByText("Could not check setup."));
				expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Username" }).value).toBe(
					"someone",
				);
				current = catalogSources;
				fireEvent.click(screen.getByRole("button", { name: "Retry" }));
				yield* Effect.promise(() => screen.findByText("Set TOKEN on your server."));
				expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Username" }).value).toBe(
					"someone",
				);
			}),
		testTimeout,
	);
	it.live(
		"names each run by its source and opens the one that was clicked",
		() =>
			Effect.gen(function* () {
				const view = mountView(
					"/settings/import-data",
					makeImportsApi(),
					makeImportsStub({
						loadRun: () => Effect.succeed(decodeRun([makeRun()])),
						loadRuns: () =>
							Effect.succeed(
								decodeRuns([
									makeRun(),
									makeRun({
										source: "open_scale",
										summary: outcomeSummary(9, 3),
										id: ImportRunId.make("run_2"),
									}),
								]),
							),
					}),
				);

				const row = yield* Effect.promise(() =>
					screen.findByRole("link", { name: /Open the Alpha Service import from/ }),
				);
				expect(row.textContent).toContain("12 created");
				expect(
					screen.getByRole("link", { name: /Open the Unknown source import from/ }).textContent,
				).toContain("9 created · 0 updated · 0 unchanged · 0 skipped · 3 unsuccessful");

				fireEvent.click(row);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(view.router.state.location.pathname).toBe("/settings/import-data/run_1"),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"shows the progress of a run that is still going",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data",
					makeImportsApi(),
					makeImportsStub({
						loadRuns: () =>
							Effect.succeed(
								decodeRuns([
									makeRun({
										finishedAt: null,
										status: "running",
										summary: outcomeSummary(3),
										activities: [
											{
												id: "read",
												wait: null,
												completed: 3,
												batchId: null,
												exactTotal: 12,
												parentId: null,
												kind: "reading",
												unit: "records",
												state: "running",
												lastAdvancedAt: "2026-08-23T11:01:00.000Z",
											},
										],
									}),
								]),
							),
					}),
				);

				const card = yield* Effect.promise(() =>
					screen.findByRole("link", { name: "Open the Alpha Service import in progress" }),
				);
				expect(card.textContent).toContain("3 of 12 records");
				expect(card.textContent).toContain("3 added");
				expect(within(card).getByRole("progressbar").getAttribute("aria-valuetext")).toBe(
					"3 of 12 records",
				);
			}),
		testTimeout,
	);

	it.live(
		"offers the wizard from the empty state",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data",
					makeImportsApi(),
					makeImportsStub({ loadRuns: () => Effect.succeed(decodeRuns([])) }),
				);

				yield* Effect.promise(() => screen.findByText("No imports yet"));
				expect(screen.getAllByRole("button", { name: "Start an import" })).toHaveLength(1);
			}),
		testTimeout,
	);

	it.live(
		"retries a failed run query without reloading the route",
		() =>
			Effect.gen(function* () {
				let available = false;
				mountView(
					"/settings/import-data",
					makeImportsApi(),
					makeImportsStub({
						loadRuns: () =>
							available
								? Effect.succeed(decodeRuns([makeRun()]))
								: Effect.fail(new ImportsLoadError({ stage: "runs", cause: new Error("down") })),
					}),
				);

				yield* Effect.promise(() => screen.findByText("Unable to load imports"));
				available = true;
				fireEvent.click(screen.getByRole("button", { name: "Try again" }));

				yield* Effect.promise(() =>
					screen.findByRole("link", { name: /Open the Alpha Service import from/ }),
				);
			}),
		testTimeout,
	);

	it.live(
		"requests the configured next page size while keeping the current list visible",
		() =>
			Effect.gen(function* () {
				const limits: number[] = [];
				mountView(
					"/settings/import-data",
					makeImportsApi(),
					makeImportsStub({
						loadRuns: (_client, input) => {
							limits.push(input.limit);
							return Effect.succeed(decodeRuns([makeRun()], limits.length === 1));
						},
					}),
				);

				yield* Effect.promise(() =>
					screen.findByRole("link", { name: /Open the Alpha Service import from/ }),
				);
				fireEvent.click(screen.getByRole("button", { name: "Show older imports" }));

				expect(
					screen.getByRole("link", { name: /Open the Alpha Service import from/ }),
				).not.toBeNull();
				yield* Effect.promise(() => waitFor(() => expect(limits).toEqual([LIMIT, LIMIT * 2])));
			}),
		testTimeout,
	);

	it.live(
		"starts an import and refreshes the active expanded list query",
		() =>
			Effect.gen(function* () {
				const started: Record<string, unknown>[] = [];
				const limits: number[] = [];
				const view = mountView(
					"/settings/import-data",
					makeImportsApi({
						createRun: (_scope, request) => {
							started.push(request.payload);
							return Effect.succeed({ id: "run_1" });
						},
					}),
					makeImportsStub({
						loadRuns: (_client, input) => {
							limits.push(input.limit);
							return Effect.succeed(
								decodeRuns(
									limits.length < 3
										? [makeRun()]
										: [
												makeRun({
													source: "beta-service",
													pluginInstallationId: "fixture-installation",
												}),
											],
									limits.length === 1,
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
				yield* Effect.promise(() => waitFor(() => expect(limits).toEqual([LIMIT, LIMIT * 2])));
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
				expect(limits).toEqual([LIMIT, LIMIT * 2, LIMIT * 2]);
				expect(screen.queryByRole("dialog", { name: "Start an import" })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"reveals the export steps for a source that documents them",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data",
					makeImportsApi(),
					makeImportsStub({ loadRuns: () => Effect.succeed(decodeRuns([])) }),
				);

				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Start an import" })),
				);
				const dialog = yield* Effect.promise(() =>
					screen.findByRole("dialog", { name: "Start an import" }),
				);
				fireEvent.click(within(dialog).getByRole("button", { name: "Import from Alpha Service" }));

				const help = yield* Effect.promise(() =>
					screen.findByRole("button", { name: "Where do I find this file?" }),
				);
				expect(screen.queryByText("Open the Alpha Service app")).toBeNull();
				fireEvent.click(help);
				expect(screen.getByText("Open the Alpha Service app")).not.toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"explains what a source still needs before it can be chosen",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data",
					makeImportsApi(),
					makeImportsStub({ loadRuns: () => Effect.succeed(decodeRuns([])) }),
					[lockedSource],
				);

				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Start an import" })),
				);
				const dialog = yield* Effect.promise(() =>
					screen.findByRole("dialog", { name: "Start an import" }),
				);

				const option = within(dialog).getByRole("button", { name: "Gamma Service is unavailable" });
				expect(option.hasAttribute("disabled")).toBe(true);
				expect(within(dialog).getByText("Set RYOT_FIXTURE_TOKEN on your server.")).not.toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"returns to the details step when the server rejects the input",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data",
					makeImportsApi({
						createRun: () =>
							Effect.fail(startFailure({ field: "username", code: "invalid-input" })),
					}),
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
					screen.findByText("Some of these details could not be used. Check them and try again."),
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
					makeImportsApi({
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
					}),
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
					screen.findByText("Set CLIENT_ID for this source. One more setup step is also required."),
				);
				expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Username" }).value).toBe(
					"someone",
				);
			}),
		testTimeout,
	);

	it.live(
		"keeps the failure visible when the services cannot be listed",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data",
					makeImportsApi(),
					makeImportsStub({ loadRuns: () => Effect.succeed(decodeRuns([])) }),
					null,
				);

				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Start an import" })),
				);
				const dialog = yield* Effect.promise(() =>
					screen.findByRole("dialog", { name: "Start an import" }),
				);

				expect(within(dialog).getByText("Unable to load services")).not.toBeNull();
				expect(within(dialog).queryByText(/down/)).toBeNull();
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
					makeImportsApi(),
					makeImportsStub({ loadRun: () => Effect.succeed(decodeRun([makeRun()])) }),
					[alphaSource],
					issues,
				);
				yield* Effect.promise(() => screen.findByText("Entry 0 · warning"));
				expect(screen.getByText("Record: row-0 · Source: source-0")).not.toBeNull();
				expect(screen.queryByText("Entry 25 · error")).toBeNull();
				fireEvent.click(screen.getByRole("button", { name: "Show more record issues" }));
				yield* Effect.promise(() => screen.findByText("Entry 25 · error"));
				expect(screen.getAllByText("Entry 0 · warning")).toHaveLength(1);
				expect(screen.queryByRole("button", { name: "Show more record issues" })).toBeNull();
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
					makeImportsApi(),
					makeImportsStub({
						loadRun: () => {
							loads += 1;
							return loads === 1
								? Effect.fail(new ImportsLoadError({ stage: "run", cause: new Error("down") }))
								: Effect.succeed(decodeRun([makeRun()]));
						},
					}),
				);

				yield* Effect.promise(() => screen.findByText("Unable to load this import"));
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
		"keeps an ordinary detail retry query-owned",
		() =>
			Effect.gen(function* () {
				let loads = 0;
				let retry = false;
				mountView(
					"/settings/import-data/run_1",
					makeImportsApi(),
					makeImportsStub({
						loadRun: () => {
							loads += 1;
							return loads > 1 && !retry
								? Effect.fail(new ImportsLoadError({ stage: "run", cause: new Error("down") }))
								: Effect.succeed(decodeRun([makeRun()]));
						},
					}),
				);

				yield* Effect.promise(() => screen.findByText("Unable to load this import"));
				retry = true;
				fireEvent.click(screen.getByRole("button", { name: "Try again" }));

				yield* Effect.promise(() =>
					screen.findByRole("heading", { level: 1, name: "Alpha Service" }),
				);
				expect(loads).toBeGreaterThan(2);
			}),
		testTimeout,
	);

	it.live(
		"shows committed counts and attributed record issues",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data/run_1",
					makeImportsApi(),
					makeImportsStub({
						loadRun: () =>
							Effect.succeed(
								decodeRun([
									makeRun({
										summary: outcomeSummary(11, 1),
										inputSummary: { fileNames: ["a.csv"] },
									}),
								]),
							),
					}),
					[alphaSource],
					[
						{
							id: "issue-1",
							severity: "error",
							recordKind: "entry",
							operationId: "entry-5",
							reason: { key: null, code: "input-transformation-failed" },
							attribution: {
								recordId: "record-5",
								sourceIdentifier: "row-5",
								sourceLabel: "Morning entry",
							},
						},
					],
				);

				yield* Effect.promise(() =>
					screen.findByRole("heading", { level: 1, name: "Alpha Service" }),
				);
				expect(screen.getByText("From a.csv")).not.toBeNull();
				expect(screen.getByRole("heading", { name: "Completed with issues" })).not.toBeNull();
				expect(screen.getByText("11 added")).not.toBeNull();
				yield* Effect.promise(() => screen.findByText("Morning entry · error"));
				expect(screen.getByText("Could not read this record.")).not.toBeNull();
				expect(screen.getByText("Technical details").closest("details")?.hasAttribute("open")).toBe(
					false,
				);
				expect(screen.getByText("entry · input-transformation-failed")).not.toBeNull();
				expect(screen.getByText("Record: record-5 · Source: row-5")).not.toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"hides the issue download when the import has no issues",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data/run_1",
					makeImportsApi(),
					makeImportsStub({ loadRun: () => Effect.succeed(decodeRun([makeRun()])) }),
				);
				yield* Effect.promise(() =>
					screen.findByRole("heading", { level: 1, name: "Alpha Service" }),
				);
				expect(screen.queryByRole("button", { name: "Download issues" })).toBeNull();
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
					makeImportsApi({
						downloadIssues: (_scope, runId) => {
							downloads.push(runId);
							return downloads.length === 1
								? Effect.fail(new AuthenticatedApiError({ cause: 500 }))
								: Effect.void;
						},
					}),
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
					"Could not download these issues. Try again.",
				);

				fireEvent.click(screen.getByRole("button", { name: "Download issues" }));
				yield* Effect.promise(() => waitFor(() => expect(downloads).toEqual(["run_1", "run_1"])));
				expect(screen.queryByRole("alert")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"explains why a failed run stopped",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data/run_1",
					makeImportsApi(),
					makeImportsStub({
						loadRun: () =>
							Effect.succeed(
								decodeRun([
									makeRun({ status: "failed", failureReason: { code: "source-fetch-failed" } }),
								]),
							),
					}),
				);

				yield* Effect.promise(() => screen.findByText("Source unavailable"));
				expect(
					screen.getByText(
						"The source could not be read. Check its availability, then start the import again.",
					),
				).not.toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"shows the source's explanation of a failed run instead of the generic notice",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data/run_1",
					makeImportsApi(),
					makeImportsStub({
						loadRun: () =>
							Effect.succeed(
								decodeRun([
									makeRun({
										status: "failed",
										failureReason: {
											code: "input-transformation-failed",
											detail: kernelMessage("client.imports.download-issues"),
										},
									}),
								]),
							),
					}),
				);

				yield* Effect.promise(() => screen.findAllByText("Download issues"));
				expect(screen.queryByText("Data unreadable")).toBeNull();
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
					makeImportsApi({
						deleteRun: (_scope, request) => {
							deleted.push(request.params.runId);
							return Effect.succeed({ id: request.params.runId });
						},
					}),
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
					within(dialog).getByText(/All committed changes remain in your library/),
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
		"requires the exact phrase before cancelling an active import",
		() =>
			Effect.gen(function* () {
				const cancelled: string[] = [];
				mountView(
					"/settings/import-data/run_1",
					makeImportsApi({
						cancelRun: (_scope, request) => {
							cancelled.push(request.params.runId);
							return Effect.succeed({ id: request.params.runId });
						},
					}),
					makeImportsStub({
						loadRun: () =>
							Effect.succeed(decodeRun([makeRun({ finishedAt: null, status: "running" })])),
					}),
				);

				yield* Effect.promise(() =>
					screen.findByRole("heading", { level: 1, name: "Alpha Service" }),
				);
				fireEvent.click(screen.getByRole("button", { name: "Import actions" }));
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("menuitem", { name: "Cancel import" })),
				);
				const dialog = yield* Effect.promise(() => screen.findByRole("alertdialog"));
				const confirm = within(dialog).getByRole<HTMLButtonElement>("button", {
					name: "Cancel import",
				});
				const phrase = within(dialog).getByRole("textbox", {
					name: 'Type "Cancel this import" to confirm',
				});
				expect(confirm.disabled).toBe(true);
				fireEvent.change(phrase, { target: { value: "cancel this import" } });
				expect(confirm.disabled).toBe(true);
				fireEvent.change(phrase, { target: { value: "Cancel this import" } });
				expect(confirm.disabled).toBe(false);
				fireEvent.click(confirm);
				yield* Effect.promise(() => waitFor(() => expect(cancelled).toEqual(["run_1"])));
				expect(
					screen.getByText(
						"This keeps running on your server, even if you close Ryot or the server restarts.",
					),
				).not.toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"keeps a blocked delivery cancelable with its fixed setup deadline",
		() =>
			Effect.gen(function* () {
				mountView(
					"/settings/import-data/run_1",
					makeImportsApi(),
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
				yield* Effect.promise(() => screen.findByText("Set CLIENT_ID for this source."));
				expect(screen.getByText(/The deadline does not extend/)).not.toBeNull();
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
					makeImportsApi(),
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
				yield* Effect.promise(() => screen.findByText(/Fix setup, then send a new delivery/));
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
					makeImportsApi(),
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

	it.live(
		"uses the route not-found state for a blank run id without loading detail",
		() =>
			Effect.gen(function* () {
				let loads = 0;
				mountView(
					"/settings/import-data/%20",
					makeImportsApi(),
					makeImportsStub({
						loadRun: () => {
							loads += 1;
							return Effect.succeed(decodeRun([makeRun()]));
						},
					}),
				);

				yield* Effect.promise(() => screen.findByText("Import not found"));
				expect(loads).toBe(0);
			}),
		testTimeout,
	);
});
