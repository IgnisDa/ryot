import { expect } from "bun:test";

import {
	PluginConflictError,
	type PluginInspection,
} from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Layer, ManagedRuntime } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import type { PluginInstallationsApi } from "#/api/plugin-installations";
import {
	KernelApiTestLayer,
	makePluginInstallationsApi,
	makeRyotQLApi,
	makeUploadsApi,
	unused,
} from "#/api/ports.test-layer";
import { FileDownloads } from "#/modules/downloads/file";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import {
	type PendingPluginActivation,
	PluginManagementService,
} from "#/modules/plugins/management/service";
import { pendingActivation } from "#/modules/plugins/management/service.test-fixtures";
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
	makePublicApiStub,
	makeStorageStubLayer,
	makeUserSettingsStub,
	ManagedAssetRouteStubs,
	NavigationRouteStubs,
	NotificationChannelRouteStubs,
	OAuthRouteStubs,
	PagesApiRouteStubs,
	ProviderAddRouteStubs,
	ServerStub,
	theme,
} from "#/routes/-route-fixtures";

const inspection: PluginInspection = {
	configSchema: {
		unknownKeys: "strict",
		fields: {
			region: {
				type: "string",
				description: "Region",
				validation: { required: true },
				label: { key: "plugin.region" },
			},
		},
	},
	review: {
		impact: [],
		baseCatalogs: {},
		catalogs: {
			en: testCatalog("unused", {
				"plugin.region": "Region",
				"plugin.name": "Whiskey Shelf",
				"plugin.description": "Tracks tastings.",
			}).catalog,
		},
		metadata: {
			icon: "puzzle",
			version: "1.2.0",
			name: { key: "plugin.name" },
			description: { key: "plugin.description" },
			packageId: PluginPackageId.make("test/whiskey"),
		},
		changes: [
			{ kind: "site", origin: "https://api.example.com" },
			{ kind: "site", origin: "http://media.lan:8096" },
			{ kind: "site", origin: "https://*.cdn.example.com" },
			{ kind: "entered-server", source: { kind: "config" } },
			{ auth: "user", reason: "added", kind: "operation", title: "Log tasting" },
		],
	},
};

const fileListOf = (file: File) => ({
	0: file,
	length: 1,
	item: (index: number) => (index === 0 ? file : null),
});

const makeUploads = () => {
	let uploaded = 0;
	return makeUploadsApi({
		putBytes: () =>
			Effect.sync(() => {
				uploaded += 1;
				return { token: `upload_${uploaded}`, expiresAt: "2099-01-01T00:00:00Z" };
			}),
		createIntent: () =>
			Effect.succeed({
				headers: {},
				intentId: "intent_1",
				method: "PUT" as const,
				expiresAt: "2099-01-01T00:00:00Z",
				uploadUrl: "uploads/intents/intent_1?ticket=signed",
			}),
	});
};

const pageInfo = { limit: 100, hasMore: false, nextCursor: null };

const managedPlugins = (pendingActivations: () => readonly PendingPluginActivation[]) =>
	makeRyotQLApi({
		execute: (_scope, request) =>
			Effect.sync(() => {
				const queries = bindTestRequest(request.payload).queries;
				const items = {
					activations: pendingActivations(),
					user: [{ canChange: false, publisher: "test" }],
				};
				const name =
					["activations", "user", "workspaces"].find((key) => key in queries) ?? "installations";
				return {
					data: {
						[name]: {
							pageInfo,
							type: "rows" as const,
							items: name === "activations" || name === "user" ? items[name] : [],
						},
					},
				};
			}),
	});

const mountView = (
	api: Partial<PluginInstallationsApi["Service"]>,
	pendingActivations: () => readonly PendingPluginActivation[] = () => [],
) => {
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			ProviderAddRouteStubs,
			ImportsRouteStubs,
			IntegrationRouteStubs,
			NotificationChannelRouteStubs,
			makeAuthStub(),
			InstanceAdminRouteStubs,
			ServerStub,
			ManagedAssetRouteStubs,
			makePublicApiStub(["pro"]),
			KernelApiTestLayer,
			managedPlugins(pendingActivations),
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
			makeUserSettingsStub(),
			makePluginCatalogEventsTestLayer().layer,
			makePluginCatalog(catalog),
			DeviceRouteStubs,
			NavigationRouteStubs,
			CustomizeRouteStubs,
			pluginBridgeServicesTestLayer,
			makeUploads(),
			PluginManagementService.layer.pipe(
				Layer.provide(
					Layer.merge(
						makePluginInstallationsApi(api),
						Layer.succeed(FileDownloads, { download: unused }),
					),
				),
			),
		).pipe(
			Layer.provideMerge(OAuthRouteStubs),
			Layer.provideMerge(makeStorageStubLayer("fixture")),
		),
	);
	const router = getRouter(
		{ i18n, theme, runtime, backInterceptors: createBackInterceptors() },
		createMemoryHistory({ initialEntries: ["/settings/plugins"] }),
	);
	return render(<RouterProvider router={router} />);
};

const chooseArchive = Effect.gen(function* () {
	fireEvent.click(
		yield* Effect.promise(() => screen.findByRole("button", { name: "Install plugin" })),
	);
	const wizard = within(yield* Effect.promise(() => screen.findByRole("dialog")));
	fireEvent.click(wizard.getByRole("button", { name: "Choose a file for Plugin archive" }));
	const input = yield* Effect.promise(() =>
		waitFor(() => {
			const found = document.querySelector('input[type="file"]');
			if (!(found instanceof HTMLInputElement)) {
				throw new Error("the file chooser was never mounted");
			}
			return found;
		}),
	);
	const archive = new File([new Uint8Array([80, 75, 3, 4])], "whiskey.zip", {
		type: "application/zip",
	});
	fireEvent.change(input, { target: { files: fileListOf(archive) } });
	yield* Effect.promise(() => wizard.findByText("4B · Ready to review"));
	fireEvent.click(wizard.getByRole("button", { name: "Continue" }));
	return wizard;
});

it.live(
	"installs an inspected archive with initial configuration only after the risks are acknowledged",
	() =>
		Effect.gen(function* () {
			const calls: unknown[] = [];
			mountView({
				inspect: (_scope, request) => {
					calls.push({ inspect: request.payload });
					return Effect.succeed(inspection);
				},
				install: (_scope, request) => {
					calls.push({ install: request.payload });
					return Effect.succeed({
						id: "installation",
						status: "active" as const,
						activationId: "activation",
						pluginId: PluginId.make("plugin"),
					});
				},
			});
			const wizard = yield* chooseArchive;

			yield* Effect.promise(() => wizard.findByText("Whiskey Shelf"));
			expect(wizard.getByText("test/whiskey")).toBeTruthy();
			expect(wizard.getByText("Log tasting")).toBeTruthy();
			expect(wizard.getByText("New action that can change your data")).toBeTruthy();
			expect(wizard.getByText("api.example.com")).toBeTruthy();
			expect(wizard.getByText("http://media.lan:8096")).toBeTruthy();
			expect(wizard.getByText("Subdomains of cdn.example.com")).toBeTruthy();
			expect(wizard.getByText("Servers you enter in its settings")).toBeTruthy();
			expect(wizard.getByText("It can send your data to these sites.")).toBeTruthy();
			const proceed = wizard.getByRole("button", { name: "Continue" });
			expect(proceed.hasAttribute("disabled")).toBe(true);
			fireEvent.click(
				wizard.getByLabelText("I understand these risks and trust this plugin's publisher."),
			);
			fireEvent.click(proceed);

			fireEvent.click(
				yield* Effect.promise(() => wizard.findByRole("button", { name: "Install plugin" })),
			);
			yield* Effect.promise(() => wizard.findByText("Region is required"));
			expect(calls).toEqual([{ inspect: { uploadToken: "upload_1" } }]);
			fireEvent.change(wizard.getByLabelText("Region"), { target: { value: "eu" } });
			fireEvent.click(wizard.getByRole("button", { name: "Install plugin" }));

			yield* Effect.promise(() =>
				screen.findByText("Plugin installed. It finishes setting up in the background."),
			);
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(calls).toEqual([
				{ inspect: { uploadToken: "upload_1" } },
				{
					install: {
						uploadToken: "upload_1",
						config: { region: "eu" },
						approved: { impact: [], changes: inspection.review.changes },
					},
				},
			]);
		}),
	testTimeout,
);

it.live(
	"installs a plugin without configuration from the review step",
	() =>
		Effect.gen(function* () {
			const installs: unknown[] = [];
			mountView({
				inspect: () =>
					Effect.succeed({
						review: { ...inspection.review, changes: [] },
						configSchema: { fields: {}, unknownKeys: "strict" as const },
					}),
				install: (_scope, request) => {
					installs.push(request.payload);
					return Effect.succeed({
						id: "installation",
						status: "active" as const,
						activationId: "activation",
						pluginId: PluginId.make("plugin"),
					});
				},
			});
			const wizard = yield* chooseArchive;

			yield* Effect.promise(() => wizard.findByText("Step 2 of 2 · Review the plugin"));
			expect(wizard.queryByText("Nothing here needs your approval.")).toBeNull();
			expect(wizard.queryByText("It can send your data to these sites.")).toBeNull();
			const install = wizard.getByRole("button", { name: "Install plugin" });
			expect(install.hasAttribute("disabled")).toBe(true);
			fireEvent.click(
				wizard.getByLabelText("I understand these risks and trust this plugin's publisher."),
			);
			fireEvent.click(install);

			yield* Effect.promise(() =>
				screen.findByText("Plugin installed. It finishes setting up in the background."),
			);
			expect(installs).toEqual([
				{ config: {}, uploadToken: "upload_1", approved: { impact: [], changes: [] } },
			]);
		}),
	testTimeout,
);

it.live(
	"keeps the archive step open with the existing error copy when inspection is rejected",
	() =>
		Effect.gen(function* () {
			mountView({
				inspect: () =>
					Effect.fail(
						new AuthenticatedApiError({
							cause: new PluginConflictError({
								reason: {
									code: "already-installed",
									packageId: PluginPackageId.make("test/whiskey"),
								},
							}),
						}),
					),
			});
			const wizard = yield* chooseArchive;

			yield* Effect.promise(() => wizard.findByText("This plugin is already installed."));
			expect(wizard.queryByText("Only install plugins you trust")).toBeNull();
		}),
	testTimeout,
);

const staleReview = () =>
	Effect.fail(
		new AuthenticatedApiError({
			cause: new PluginConflictError({ reason: { code: "activation-review-stale" } }),
		}),
	);

it.live(
	"inspects a fresh upload and asks for review again when the reviewed changes went stale",
	() =>
		Effect.gen(function* () {
			const calls: unknown[] = [];
			const reviews = [
				[{ kind: "site" as const, origin: "https://api.example.com" }],
				[
					{ kind: "site" as const, origin: "https://api.example.com" },
					{ kind: "site" as const, origin: "https://uploads.example.com" },
				],
			];
			mountView({
				inspect: (_scope, request) => {
					calls.push({ inspect: request.payload });
					return Effect.succeed({
						configSchema: { fields: {}, unknownKeys: "strict" as const },
						review: { ...inspection.review, changes: reviews[calls.length > 1 ? 1 : 0] ?? [] },
					});
				},
				install: (_scope, request) => {
					calls.push({ install: request.payload });
					return calls.length === 2
						? staleReview()
						: Effect.succeed({
								id: "installation",
								status: "active" as const,
								activationId: "activation",
								pluginId: PluginId.make("plugin"),
							});
				},
			});
			const wizard = yield* chooseArchive;
			const acknowledge = () =>
				fireEvent.click(
					wizard.getByLabelText("I understand these risks and trust this plugin's publisher."),
				);

			yield* Effect.promise(() => wizard.findByText("api.example.com"));
			acknowledge();
			fireEvent.click(wizard.getByRole("button", { name: "Install plugin" }));

			yield* Effect.promise(() => wizard.findByText("uploads.example.com"));
			expect(
				wizard.getByText("The changes you reviewed are out of date. Review them again."),
			).toBeTruthy();
			const install = wizard.getByRole("button", { name: "Install plugin" });
			expect(install.hasAttribute("disabled")).toBe(true);
			acknowledge();
			fireEvent.click(install);

			yield* Effect.promise(() =>
				screen.findByText("Plugin installed. It finishes setting up in the background."),
			);
			expect(calls).toEqual([
				{ inspect: { uploadToken: "upload_1" } },
				{
					install: {
						config: {},
						uploadToken: "upload_1",
						approved: { impact: [], changes: reviews[0] },
					},
				},
				{ inspect: { uploadToken: "upload_2" } },
				{
					install: {
						config: {},
						uploadToken: "upload_2",
						approved: { impact: [], changes: reviews[1] },
					},
				},
			]);
		}),
	testTimeout,
);

it.live(
	"checks a fresh upload while the configure step waits, then asks for review again",
	() =>
		Effect.gen(function* () {
			const inspected = yield* Deferred.make<void>();
			const uploads: unknown[] = [];
			const changed = [
				...inspection.review.changes,
				{ kind: "site" as const, origin: "https://uploads.example.com" },
			];
			mountView({
				install: () => staleReview(),
				inspect: (_scope, request) => {
					uploads.push(request.payload.uploadToken);
					return uploads.length === 1
						? Effect.succeed(inspection)
						: Deferred.await(inspected).pipe(
								Effect.as({ ...inspection, review: { ...inspection.review, changes: changed } }),
							);
				},
			});
			const wizard = yield* chooseArchive;

			yield* Effect.promise(() => wizard.findByText("Whiskey Shelf"));
			fireEvent.click(
				wizard.getByLabelText("I understand these risks and trust this plugin's publisher."),
			);
			fireEvent.click(wizard.getByRole("button", { name: "Continue" }));
			fireEvent.change(yield* Effect.promise(() => wizard.findByLabelText("Region")), {
				target: { value: "eu" },
			});
			fireEvent.click(wizard.getByRole("button", { name: "Install plugin" }));

			const checking = yield* Effect.promise(() =>
				wizard.findByRole("button", { name: "Checking archive…" }),
			);
			expect(checking.hasAttribute("disabled")).toBe(true);
			expect(wizard.getByRole("button", { name: "Back" }).hasAttribute("disabled")).toBe(true);
			yield* Deferred.succeed(inspected, undefined);

			yield* Effect.promise(() => wizard.findByText("uploads.example.com"));
			expect(
				wizard.getByText("The changes you reviewed are out of date. Review them again."),
			).toBeTruthy();
			expect(uploads).toEqual(["upload_1", "upload_2"]);
		}),
	testTimeout,
);

it.live(
	"shows the updated review of a pending activation whose approval went stale, then approves it",
	() =>
		Effect.gen(function* () {
			const approvals: unknown[] = [];
			let pending = [pendingActivation()];
			mountView(
				{
					approveActivation: (_scope, request) => {
						approvals.push(request);
						if (approvals.length === 1) {
							pending = [
								pendingActivation({
									reviewRevision: 3,
									review: {
										...pendingActivation().review,
										impact: [
											{
												count: 4,
												type: "entity",
												kind: "type-removed",
												name: { key: "plugin.name" },
											},
										],
									},
								}),
							];
							return staleReview();
						}
						pending = [];
						return Effect.succeed({ id: "installation", pluginId: PluginId.make("plugin") });
					},
				},
				() => pending,
			);

			const section = within(
				(yield* Effect.promise(() =>
					screen.findByRole("heading", { name: "Waiting for approval" }),
				)).parentElement ?? document.body,
			);
			expect(section.getByText("Whiskey Shelf")).toBeTruthy();
			expect(section.getByText("v1.0.0 → v1.1.0")).toBeTruthy();
			expect(section.getByText("api.example.com")).toBeTruthy();
			fireEvent.click(section.getByRole("button", { name: "Approve Whiskey Shelf" }));

			yield* Effect.promise(() => section.findByText("Deletes 4 items"));
			expect(
				screen.getByText("The changes you reviewed are out of date. Review them again."),
			).toBeTruthy();
			fireEvent.click(section.getByRole("button", { name: "Approve Whiskey Shelf" }));

			yield* Effect.promise(() => screen.findByText("Changes approved."));
			yield* Effect.promise(() =>
				waitFor(() => {
					expect(screen.queryByRole("heading", { name: "Waiting for approval" })).toBeNull();
				}),
			);
			expect(approvals).toEqual([
				{ payload: { reviewRevision: 2 }, params: { pendingActivationId: "pending-activation" } },
				{ payload: { reviewRevision: 3 }, params: { pendingActivationId: "pending-activation" } },
			]);
		}),
	testTimeout,
);

it.live(
	"declines a pending activation at the review revision it shows",
	() =>
		Effect.gen(function* () {
			const declines: unknown[] = [];
			let pending = [pendingActivation()];
			mountView(
				{
					declineActivation: (_scope, request) =>
						Effect.sync(() => {
							declines.push(request.params);
							pending = [];
						}),
				},
				() => pending,
			);

			fireEvent.click(
				yield* Effect.promise(() => screen.findByRole("button", { name: "Decline Whiskey Shelf" })),
			);

			yield* Effect.promise(() => screen.findByText("Changes declined."));
			yield* Effect.promise(() =>
				waitFor(() => {
					expect(screen.queryByRole("heading", { name: "Waiting for approval" })).toBeNull();
				}),
			);
			expect(declines).toEqual([{ reviewRevision: 2, pendingActivationId: "pending-activation" }]);
		}),
	testTimeout,
);
