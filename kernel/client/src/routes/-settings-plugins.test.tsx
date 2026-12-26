import { expect } from "bun:test";

import {
	PluginConflictError,
	type PluginInspection,
} from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Layer } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { type AuthenticatedApiOverrides, unused, uploadsTestLayer } from "#/api/ports.test-layer";
import { FileDownloads } from "#/modules/downloads/file";
import {
	type ManagedPluginInstallation,
	type PendingPluginActivation,
	PluginManagementService,
} from "#/modules/plugins/management/service";
import {
	managedInstallation,
	pendingActivation,
} from "#/modules/plugins/management/service.test-fixtures";
import {
	makePublicApiStub,
	makeRouteApiStubs,
	mountRoute,
	pluginMessages,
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
			{ kind: "site", origin: "http://garden.lan:8096" },
			{ kind: "site", origin: "https://*.cdn.example.com" },
			{ kind: "entered-server", source: { kind: "config" } },
			{ kind: "operation", title: "Log tasting" },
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
	return uploadsTestLayer({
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

type InstallationRow = Pick<PluginInspection, "configSchema"> &
	Omit<ManagedPluginInstallation, "configSchema">;

const managedPlugins = (
	pendingActivations: () => readonly PendingPluginActivation[],
	installations: Effect.Effect<readonly InstallationRow[]>,
) =>
	({
		execute: (_scope, request) =>
			Effect.map(installations, (installed) => {
				const queries = bindTestRequest(request.payload).queries;
				const items = {
					workspaces: [],
					installations: installed,
					activations: pendingActivations(),
					user: [{ canChange: false, publisher: "test" }],
				};
				const name =
					(["activations", "user", "workspaces"] as const).find((key) => key in queries) ??
					"installations";
				return { data: { [name]: { pageInfo, items: items[name], type: "rows" as const } } };
			}),
	}) satisfies AuthenticatedApiOverrides["ryotql"];

const mountView = (
	api: Partial<NonNullable<AuthenticatedApiOverrides["plugins"]>>,
	pendingActivations: () => readonly PendingPluginActivation[] = () => [],
	installations: Effect.Effect<readonly InstallationRow[]> = Effect.succeed([]),
) => {
	const routeApi = makeRouteApiStubs({
		plugins: api,
		ryotql: managedPlugins(pendingActivations, installations),
	});
	return mountRoute("/settings/plugins", {
		overrides: Layer.mergeAll(
			makePublicApiStub(["pro"]),
			routeApi,
			makeUploads(),
			PluginManagementService.layer.pipe(
				Layer.provide(Layer.merge(routeApi, Layer.succeed(FileDownloads, { download: unused }))),
			),
		),
	});
};

const chooseArchive = Effect.fn(function* (opener: string) {
	fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: opener })));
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
	yield* Effect.promise(() => wizard.findByText("4B"));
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
			const wizard = yield* chooseArchive("Install plugin");

			yield* Effect.promise(() => wizard.findByText("Whiskey Shelf"));
			expect(wizard.getByText("test/whiskey")).toBeTruthy();
			expect(wizard.getByText("Log tasting")).toBeTruthy();
			expect(wizard.getByText("New action that can change your data")).toBeTruthy();
			expect(wizard.getByText("api.example.com")).toBeTruthy();
			expect(wizard.getByText("http://garden.lan:8096")).toBeTruthy();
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
						approved: { changes: inspection.review.changes },
					},
				},
			]);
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
			const wizard = yield* chooseArchive("Install plugin");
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
				{ install: { config: {}, uploadToken: "upload_1", approved: { changes: reviews[0] } } },
				{ inspect: { uploadToken: "upload_2" } },
				{ install: { config: {}, uploadToken: "upload_2", approved: { changes: reviews[1] } } },
			]);
		}),
	testTimeout,
);

it.live(
	"updates a plugin with the configuration just saved, even when the list refreshes late",
	() =>
		Effect.gen(function* () {
			const refreshed = yield* Deferred.make<void>();
			const updates: unknown[] = [];
			let saved = false;
			const installation = {
				...managedInstallation({
					health: "ready",
					healthReason: null,
					config: { region: "eu" },
					incompatibilityReason: null,
				}),
				configSchema: inspection.configSchema,
			};
			mountView(
				{
					...pluginMessages(testCatalog(installation.pluginId, { "plugin.region": "Region" })),
					inspect: () => Effect.succeed(inspection),
					updatePluginState: () =>
						Effect.sync(() => {
							saved = true;
							return { id: installation.installationId, pluginId: installation.pluginId };
						}),
					update: (_scope, request) =>
						Effect.sync(() => {
							updates.push(request.payload.config);
							return {
								status: "active" as const,
								pluginId: installation.pluginId,
								id: installation.installationId,
							};
						}),
				},
				undefined,
				Effect.suspend(() =>
					saved
						? Effect.as(Deferred.await(refreshed), [{ ...installation, config: { region: "us" } }])
						: Effect.succeed([installation]),
				),
			);
			fireEvent.change(yield* Effect.promise(() => screen.findByLabelText("Region")), {
				target: { value: "us" },
			});
			fireEvent.click(screen.getByRole("button", { name: "Save configuration" }));
			yield* Effect.promise(() => screen.findByText("Configuration saved."));

			const wizard = yield* chooseArchive("Update");
			fireEvent.click(
				yield* Effect.promise(() =>
					wizard.findByLabelText("I understand these risks and trust this plugin's publisher."),
				),
			);
			fireEvent.click(wizard.getByRole("button", { name: "Continue" }));
			const region = () => wizard.getByLabelText<HTMLInputElement>("Region").value;
			yield* Effect.promise(() => waitFor(() => expect(region()).toBe("eu")));
			yield* Deferred.succeed(refreshed, undefined);
			yield* Effect.promise(() => waitFor(() => expect(region()).toBe("us")));
			fireEvent.click(wizard.getByRole("button", { name: "Update plugin" }));

			yield* Effect.promise(() => screen.findByText("Plugin updated."));
			expect(updates).toEqual([{ region: "us" }]);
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
			const wizard = yield* chooseArchive("Install plugin");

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
										changes: [{ kind: "site", origin: "https://feeds.example.com" }],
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
			expect(section.getByText("Updates from v1.0.0 to v1.1.0")).toBeTruthy();
			expect(section.getByText("api.example.com")).toBeTruthy();
			fireEvent.click(section.getByRole("button", { name: "Approve Whiskey Shelf" }));

			yield* Effect.promise(() => section.findByText("feeds.example.com"));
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
