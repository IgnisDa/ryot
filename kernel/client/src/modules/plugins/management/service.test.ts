import { expect } from "bun:test";

import {
	PluginConflictError,
	PluginFirstPartyAppRequired,
	PluginNotFoundError,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createRyotClient } from "@ryot-io/plugin-client-sdk";
import { createTestRyotAdapter } from "@ryot-io/plugin-client-sdk/testing";
import { bindTestRequest, rowsResponse } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import { PluginInstallationsApi } from "#/api/plugin-installations";
import { FileDownloads } from "#/modules/downloads/file";
import { PluginManagementService } from "#/modules/plugins/management/service";
import {
	managedInstallation,
	pendingActivation,
	pluginWorkspace,
} from "#/modules/plugins/management/service.test-fixtures";

class Commands extends Context.Service<
	Commands,
	{ readonly calls: Effect.Effect<readonly unknown[]> }
>()("@ryot-io/kernel-client/modules/plugins/management/service.test/Commands") {}

const inspectionFailures = {
	"rebuild-required": { code: "rebuild-required" },
	"build-unavailable": { code: "build-unavailable" },
	"ryot-upgrade-required": { release: "11.3.0", code: "ryot-upgrade-required" },
	"source-invalid": { issue: "source-invalid", code: "package-archive-invalid" },
	"manifest-invalid": { issue: "manifest-invalid", code: "package-archive-invalid" },
	"entry-count-exceeded": { issue: "entry-count-exceeded", code: "package-archive-invalid" },
	"build-failed": {
		code: "build-failed",
		diagnostics: [
			{
				line: 3,
				column: 7,
				code: "TS2304",
				phase: "compile",
				severity: "error",
				file: "backend/operations/search.ts",
				message: "Cannot find name 'query'.",
			},
		],
	},
} as const;

const dependencies = Layer.effectContext(
	Effect.gen(function* () {
		const calls = yield* Ref.make<readonly unknown[]>([]);
		const installation = managedInstallation();
		const record = (method: string, request: unknown) =>
			Ref.update(calls, (all) => [...all, { method, request }]).pipe(
				Effect.as({ id: installation.installationId, pluginId: installation.pluginId }),
			);
		return Context.make(Commands, { calls: Ref.get(calls) }).pipe(
			Context.add(FileDownloads, {
				download: (request) =>
					Ref.update(calls, (all) => [...all, { request, method: "download" }]),
			}),
			Context.add(PluginInstallationsApi, {
				update: (_scope, request) => record("state", request),
				discardWorkspace: (_scope, request) => record("discard", request).pipe(Effect.asVoid),
				declineActivation: (_scope, request) => record("decline", request).pipe(Effect.asVoid),
				updatePackage: (_scope, request) =>
					record("package", request).pipe(
						Effect.map((result) => ({ ...result, status: "active" as const })),
					),
				install: (_scope, request) =>
					record("install", request).pipe(
						Effect.map((result) => ({ ...result, activationId: "a", status: "active" as const })),
					),
				setPublisher: () =>
					Effect.fail(
						new AuthenticatedApiError({
							cause: new PluginFirstPartyAppRequired({
								reason: { code: "first-party-app-required" },
							}),
						}),
					),
				uninstall: () =>
					Effect.fail(
						new AuthenticatedApiError({
							cause: new PluginConflictError({
								reason: { code: "entity-referenced", pluginId: installation.pluginId },
							}),
						}),
					),
				createExportTicket: (_scope, request) => {
					const { pluginId, contentHash } = request.params;
					return contentHash === "collected"
						? Effect.fail(
								new AuthenticatedApiError({
									cause: new PluginNotFoundError({
										reason: { pluginId, code: "plugin-not-found" },
									}),
								}),
							)
						: record("export", request).pipe(
								Effect.as({
									url: `/plugins/revisions/${pluginId}/${contentHash}/export?ticket=short-lived`,
								}),
							);
				},
				approveActivation: (_scope, request) => {
					const { pendingActivationId } = request.params;
					if (pendingActivationId === "replaced") {
						return Effect.fail(
							new AuthenticatedApiError({
								cause: new PluginConflictError({ reason: { code: "activation-review-stale" } }),
							}),
						);
					}
					if (pendingActivationId === "withdrawn") {
						return Effect.fail(
							new AuthenticatedApiError({
								cause: new PluginNotFoundError({
									reason: { code: "pending-activation-not-found" },
								}),
							}),
						);
					}
					return record("approve", request);
				},
				inspect: (_scope, request) => {
					const reason = Object.entries(inspectionFailures).find(
						([uploadToken]) => uploadToken === request.payload.uploadToken,
					)?.[1];
					if (reason !== undefined) {
						return Effect.fail(
							new AuthenticatedApiError({ cause: new PluginRequestError({ reason }) }),
						);
					}
					return Ref.update(calls, (all) => [...all, { request, method: "inspect" }]).pipe(
						Effect.as({
							configSchema: { fields: {}, unknownKeys: "strict" as const },
							review: {
								impact: [],
								changes: [],
								catalogs: {},
								baseCatalogs: {},
								metadata: {
									icon: installation.icon,
									name: { key: "plugin.name" },
									version: installation.version,
									packageId: installation.packageId,
									description: { key: "plugin.description" },
								},
							},
						}),
					);
				},
			}),
		);
	}),
);

const scope = { userId: "user", serverUrl: ServerOrigin.make("https://ryot.example") };

const publisher = { canChange: true, publisher: null };

const managedResponse = (
	request: Parameters<typeof bindTestRequest>[0],
	installations: readonly unknown[],
	pageInfo: { readonly limit: number; readonly hasMore: boolean; readonly nextCursor: null },
) => {
	const queries = bindTestRequest(request).queries;
	if ("user" in queries) {
		return rowsResponse("user", [publisher], { ...pageInfo, limit: 1 });
	}
	if ("workspaces" in queries) {
		const { name, icon, pluginId, packageId, nameCatalogs, draftRevision } = pluginWorkspace();
		return rowsResponse(
			"workspaces",
			[
				{
					icon,
					name,
					pluginId,
					packageId,
					nameCatalogs,
					draftRevision,
					lastBuild: null,
					status: "pending",
					previewable: true,
					activeRevisionId: null,
					builtContentHash: "draft-hash",
					builtDraftRevision: draftRevision,
					builtRevisionId: "draft-revision",
				},
			],
			pageInfo,
		);
	}
	return rowsResponse("installations", installations, pageInfo);
};

layer(PluginManagementService.layer.pipe(Layer.provideMerge(dependencies)))((test) => {
	test.effect(
		"keeps quarantined installations in the management read model",
		() =>
			Effect.gen(function* () {
				const installation = managedInstallation();
				const activation = pendingActivation();
				const pageInfo = { limit: 100, hasMore: false, nextCursor: null };
				const client = createRyotClient(
					createTestRyotAdapter({
						query: (request) =>
							Effect.succeed(
								"activations" in bindTestRequest(request).queries
									? rowsResponse("activations", [activation], pageInfo)
									: managedResponse(request, [installation], pageInfo),
							),
					}),
				);
				expect(yield* (yield* PluginManagementService).load(client)).toEqual({
					publisher,
					installations: [installation],
					pendingActivations: [activation],
					workspaces: [pluginWorkspace({ isActivated: false })],
				});
			}),
		testTimeout,
	);

	test.effect(
		"keeps installations when a pending review can't be read",
		() =>
			Effect.gen(function* () {
				const installation = managedInstallation();
				const pageInfo = { limit: 100, hasMore: false, nextCursor: null };
				const client = createRyotClient(
					createTestRyotAdapter({
						query: (request) =>
							Effect.succeed(
								"activations" in bindTestRequest(request).queries
									? rowsResponse(
											"activations",
											[{ ...pendingActivation(), review: { changes: "unreadable" } }],
											pageInfo,
										)
									: managedResponse(request, [installation], pageInfo),
							),
					}),
				);
				expect(yield* (yield* PluginManagementService).load(client)).toEqual({
					publisher,
					pendingActivations: [],
					installations: [installation],
					workspaces: [pluginWorkspace({ isActivated: false })],
				});
			}),
		testTimeout,
	);

	test.effect(
		"re-enables the retained installation without uploading or selecting the system copy",
		() =>
			Effect.gen(function* () {
				const installation = managedInstallation();
				const service = yield* PluginManagementService;
				expect(
					yield* service.execute(scope, { installation, kind: "state", isHidden: false }),
				).toEqual<unknown>({ id: installation.installationId, pluginId: installation.pluginId });
				expect(yield* (yield* Commands).calls).toEqual([
					{
						method: "state",
						request: {
							payload: { isHidden: false },
							params: { installationId: "private-installation" },
						},
					},
				]);
			}),
		testTimeout,
	);

	test.effect(
		"approves and declines a pending activation at the review revision that was shown",
		() =>
			Effect.gen(function* () {
				const activation = pendingActivation();
				const service = yield* PluginManagementService;
				yield* service.execute(scope, { activation, kind: "approve" });
				yield* service.execute(scope, { activation, kind: "decline" });
				expect((yield* (yield* Commands).calls).slice(-2)).toEqual([
					{
						method: "approve",
						request: {
							payload: { reviewRevision: 2 },
							params: { pendingActivationId: "pending-activation" },
						},
					},
					{
						method: "decline",
						request: { params: { reviewRevision: 2, pendingActivationId: "pending-activation" } },
					},
				]);
			}),
		testTimeout,
	);

	test.effect(
		"marks only a replaced review as stale when approval is refused",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginManagementService;
				const stale = yield* Effect.flip(
					service.execute(scope, {
						kind: "approve",
						activation: pendingActivation({ id: "replaced" }),
					}),
				);
				const withdrawn = yield* Effect.flip(
					service.execute(scope, {
						kind: "approve",
						activation: pendingActivation({ id: "withdrawn" }),
					}),
				);
				expect([stale.reviewStale, stale.detail]).toEqual([
					true,
					kernelMessage("client.plugins.error.activation-review-stale"),
				]);
				expect([withdrawn.reviewStale, withdrawn.detail]).toEqual([
					false,
					kernelMessage("client.plugins.error.pending-activation-not-found"),
				]);
			}),
		testTimeout,
	);

	test.effect(
		"discards a draft at the draft revision that was shown",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginManagementService;
				yield* service.execute(scope, { kind: "discard", workspace: pluginWorkspace() });
				expect((yield* (yield* Commands).calls).slice(-1)).toEqual([
					{
						method: "discard",
						request: { headers: {}, params: { draftRevision: 3, pluginId: "private-owner" } },
					},
				]);
			}),
		testTimeout,
	);

	test.effect(
		"downloads an export with a ticket resolved against the server and explains a revision that no longer exists",
		() =>
			Effect.gen(function* () {
				const { pluginId, packageId } = managedInstallation();
				const service = yield* PluginManagementService;
				const revision = { pluginId, packageId, contentHash: "source-hash" };
				yield* service.execute(scope, { revision, kind: "export", installationId: undefined });
				expect((yield* (yield* Commands).calls).slice(-2)).toEqual([
					{ method: "export", request: { params: { pluginId, contentHash: "source-hash" } } },
					{
						method: "download",
						request: {
							fileName: "test-whiskey.zip",
							url: "https://ryot.example/api/plugins/revisions/private-owner/source-hash/export?ticket=short-lived",
						},
					},
				]);
				const collected = yield* Effect.flip(
					service.execute(scope, {
						kind: "export",
						installationId: undefined,
						revision: { ...revision, contentHash: "collected" },
					}),
				);
				expect(collected.detail).toEqual(kernelMessage("client.plugins.error.plugin-not-found"));
			}),
		testTimeout,
	);

	test.effect(
		"explains a change only Ryot's own apps can make",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginManagementService;
				const error = yield* Effect.flip(
					service.execute(scope, { kind: "publisher", publisher: "reader" }),
				);
				expect(error.detail).toEqual(
					kernelMessage("client.plugins.error.first-party-app-required"),
				);
			}),
		testTimeout,
	);

	test.effect(
		"explains why an installation that data still references cannot be removed",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginManagementService;
				const error = yield* Effect.flip(
					service.execute(scope, { kind: "uninstall", installation: managedInstallation() }),
				);
				expect(error.detail).toEqual(kernelMessage("client.plugins.error.entity-referenced"));
			}),
		testTimeout,
	);

	test.effect(
		"inspects an uploaded archive against the selected installation",
		() =>
			Effect.gen(function* () {
				const installation = managedInstallation();
				const service = yield* PluginManagementService;
				yield* service.inspect(scope, { installation, uploadToken: "archive-token" });
				yield* service.inspect(scope, { uploadToken: "install-token" });
				expect((yield* (yield* Commands).calls).slice(-2)).toEqual([
					{
						method: "inspect",
						request: {
							payload: { uploadToken: "archive-token", installationId: "private-installation" },
						},
					},
					{ method: "inspect", request: { payload: { uploadToken: "install-token" } } },
				]);
			}),
		testTimeout,
	);

	test.effect(
		"installs and updates packages from uploaded archive tokens with replacement config",
		() =>
			Effect.gen(function* () {
				const installation = managedInstallation();
				const service = yield* PluginManagementService;
				const config = { region: "eu" };
				const approved = {
					impact: [],
					changes: [{ kind: "site" as const, origin: "https://example.test" }],
				};
				yield* service.execute(scope, {
					config,
					approved,
					kind: "install",
					uploadToken: "install-token",
				});
				yield* service.execute(scope, {
					config,
					approved,
					installation,
					kind: "package",
					uploadToken: "archive-token",
				});
				yield* service.execute(scope, { config, installation, kind: "configure" });
				expect((yield* (yield* Commands).calls).slice(-3)).toEqual([
					{
						method: "install",
						request: { payload: { config, approved, uploadToken: "install-token" } },
					},
					{
						method: "package",
						request: {
							params: { installationId: "private-installation" },
							payload: {
								config,
								approved,
								contentHash: "source-hash",
								uploadToken: "archive-token",
							},
						},
					},
					{
						method: "state",
						request: { payload: { config }, params: { installationId: "private-installation" } },
					},
				]);
			}),
		testTimeout,
	);

	test.effect(
		"explains refused archives by whether a rebuild, a newer Ryot, another file, a source fix, or a retry is needed",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginManagementService;
				const details = [];
				for (const uploadToken of Object.keys(inspectionFailures)) {
					details.push((yield* Effect.flip(service.inspect(scope, { uploadToken }))).detail);
				}
				expect(details).toEqual([
					kernelMessage("client.plugins.error.rebuild-required"),
					kernelMessage("client.plugins.error.build-unavailable"),
					kernelMessage("client.plugins.error.ryot-upgrade-required", { release: "11.3.0" }),
					kernelMessage("client.plugins.error.archive-source-invalid"),
					kernelMessage("client.plugins.error.package-archive-invalid"),
					kernelMessage("client.plugins.error.archive-too-large"),
					kernelMessage("client.plugins.error.build-failed"),
				]);
			}),
		testTimeout,
	);

	test.effect(
		"keeps the build's diagnostics with a failed build",
		() =>
			Effect.gen(function* () {
				const service = yield* PluginManagementService;
				const failure = yield* Effect.flip(service.inspect(scope, { uploadToken: "build-failed" }));
				expect(failure.diagnostics).toEqual(inspectionFailures["build-failed"].diagnostics);
				expect(
					(yield* Effect.flip(service.inspect(scope, { uploadToken: "build-unavailable" })))
						.diagnostics,
				).toEqual([]);
			}),
		testTimeout,
	);
});
