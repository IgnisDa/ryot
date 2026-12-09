import { expect } from "bun:test";

import {
	PluginConflictError,
	type PluginInspection,
} from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import type { PluginInstallationsApi } from "#/api/plugin-installations";
import {
	KernelApiTestLayer,
	makePluginInstallationsApi,
	makeRyotQLApi,
	makeUploadsApi,
} from "#/api/ports.test-layer";
import { createBackInterceptors } from "#/modules/navigation/back-interceptors";
import { pluginBridgeServicesTestLayer } from "#/modules/pages/bridge/services.test-layer";
import { makePluginCatalogEventsTestLayer } from "#/modules/plugins/catalog/events.test-layer";
import { makePluginCatalog } from "#/modules/plugins/catalog/service.test-layer";
import { PluginManagementService } from "#/modules/plugins/management/service";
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
	network: {
		enteredServers: true,
		origins: ["https://api.example.com", "http://media.lan:8096", "https://*.cdn.example.com"],
	},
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
	operations: [
		{
			auth: "user",
			slug: "log-tasting",
			title: "Log tasting",
			description: "Records a tasting.",
			hints: { readOnly: false, idempotent: false, destructive: false },
		},
	],
};

const fileListOf = (file: File) => ({
	0: file,
	length: 1,
	item: (index: number) => (index === 0 ? file : null),
});

const uploads = makeUploadsApi({
	putBytes: () => Effect.succeed({ token: "upload_1", expiresAt: "2099-01-01T00:00:00Z" }),
	createIntent: () =>
		Effect.succeed({
			headers: {},
			intentId: "intent_1",
			method: "PUT" as const,
			expiresAt: "2099-01-01T00:00:00Z",
			uploadUrl: "uploads/intents/intent_1?ticket=signed",
		}),
});

const noInstallations = makeRyotQLApi({
	execute: () =>
		Effect.succeed({
			data: {
				installations: {
					items: [],
					type: "rows" as const,
					pageInfo: { limit: 100, hasMore: false, nextCursor: null },
				},
			},
		}),
});

const mountView = (api: Partial<PluginInstallationsApi["Service"]>) => {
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
			noInstallations,
			PagesApiRouteStubs,
			ClientPageSessionsRouteStubs,
			makeUserSettingsStub(),
			makePluginCatalogEventsTestLayer().layer,
			makePluginCatalog(catalog),
			DeviceRouteStubs,
			NavigationRouteStubs,
			CustomizeRouteStubs,
			pluginBridgeServicesTestLayer,
			uploads,
			PluginManagementService.layer.pipe(Layer.provide(makePluginInstallationsApi(api))),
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
						activationId: "activation",
						pluginId: PluginId.make("plugin"),
					});
				},
			});
			const wizard = yield* chooseArchive;

			yield* Effect.promise(() => wizard.findByText("Whiskey Shelf"));
			expect(wizard.getByText("test/whiskey")).toBeTruthy();
			expect(wizard.getByText("Log tasting")).toBeTruthy();
			expect(wizard.getByText("Changes data")).toBeTruthy();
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
				{ install: { uploadToken: "upload_1", config: { region: "eu" } } },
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
						...inspection,
						network: { origins: [], enteredServers: false },
						configSchema: { fields: {}, unknownKeys: "strict" as const },
					}),
				install: (_scope, request) => {
					installs.push(request.payload);
					return Effect.succeed({
						id: "installation",
						activationId: "activation",
						pluginId: PluginId.make("plugin"),
					});
				},
			});
			const wizard = yield* chooseArchive;

			yield* Effect.promise(() => wizard.findByText("Step 2 of 2 · Review the plugin"));
			expect(wizard.getByText("It doesn't contact any sites.")).toBeTruthy();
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
			expect(installs).toEqual([{ config: {}, uploadToken: "upload_1" }]);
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
