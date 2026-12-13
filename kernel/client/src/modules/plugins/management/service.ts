import { pluginExportFileName } from "@ryot-io/contract/modules/plugins/contract";
import {
	type PluginActivationApproval,
	PluginApprovalRequired,
	PluginConflictError,
	PluginDiagnostic,
	PluginFirstPartyAppRequired,
	type PluginInspection,
	PluginNotFoundError,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import type { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	createRyotHostMutation,
	createRyotHostQuery,
	createRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import {
	pluginDraftFileRecipe,
	type PluginDraftFilesPage,
	pluginDraftFilesRecipe,
	type PluginDraftsPage,
	pluginDraftsRecipe,
	type PluginPublisher,
	pluginPublisherRecipe,
} from "@ryot-io/ryotql-recipes/plugin-drafts";
import {
	type PluginInstallationsPage,
	pluginInstallationsRecipe,
} from "@ryot-io/ryotql-recipes/plugin-installations";
import {
	type PluginPendingActivationsPage,
	pluginPendingActivationsRecipe,
} from "@ryot-io/ryotql-recipes/plugin-pending-activations";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { Context, Effect, Layer, Schema } from "effect";

import { AuthenticatedApiError, isEntitlementRequiredError } from "#/api/authenticated";
import { resolveApiUrl } from "#/api/origin";
import { PluginInstallationsApi } from "#/api/plugin-installations";
import type { KernelRyotClient } from "#/api/ryot-client";
import type { ApiScope } from "#/api/scope";
import { KernelHostServices } from "#/host-services";
import { FileDownloads } from "#/modules/downloads/file";
import { DownloadsLive } from "#/modules/downloads/layer";

export type PluginDraft = PluginDraftsPage["items"][number];

export type ManagedPluginInstallation = PluginInstallationsPage["items"][number];

export type PendingPluginActivation = PluginPendingActivationsPage["items"][number];

const loadInstallations = (client: Pick<KernelRyotClient, "data">) =>
	readAllPages((after) =>
		client.data.query(
			pluginInstallationsRecipe,
			{},
			{ pages: { installations: { after, limit: 100 } } },
		),
	).pipe(Effect.map(({ items }) => items));

export type PluginArchiveSubmission = {
	readonly uploadToken: string;
	readonly config: PluginConfig;
	readonly approved: PluginActivationApproval;
};

export type PluginManagementAction =
	| (PluginArchiveSubmission & { readonly kind: "install" })
	| { readonly kind: "publisher"; readonly publisher: string }
	| { readonly kind: "discard"; readonly workspace: PluginDraft }
	| { readonly kind: "approve"; readonly activation: PendingPluginActivation }
	| { readonly kind: "decline"; readonly activation: PendingPluginActivation }
	| { readonly kind: "uninstall"; readonly installation: ManagedPluginInstallation }
	| (PluginArchiveSubmission & {
			readonly kind: "package";
			readonly installation: ManagedPluginInstallation;
	  })
	| {
			readonly kind: "state";
			readonly isHidden: boolean;
			readonly installation: ManagedPluginInstallation;
	  }
	| {
			readonly kind: "configure";
			readonly config: PluginConfig;
			readonly installation: ManagedPluginInstallation;
	  }
	| {
			readonly kind: "export";
			readonly revision: PluginRevisionExport;
			readonly installationId: string | undefined;
	  };

type PluginConfig = Readonly<Record<string, JsonValue>>;

/** A stored revision of the caller's private plugin. */
type PluginRevisionExport = {
	readonly pluginId: PluginId;
	readonly contentHash: string;
	readonly packageId: PluginPackageId;
};

type PluginArchiveInspectionRequest = {
	readonly uploadToken: string;
	readonly installation?: undefined | ManagedPluginInstallation;
};

type ManagedPlugins = {
	readonly publisher: PluginPublisher;
	readonly workspaces: readonly PluginDraft[];
	readonly installations: readonly ManagedPluginInstallation[];
	readonly pendingActivations: readonly PendingPluginActivation[];
};

export class PluginManagementError extends Schema.TaggedError<
	PluginManagementError,
	{ readonly brand: unique symbol }
>()("PluginManagementError", {
	detail: Message,
	reviewStale: Schema.Boolean,
	diagnostics: Schema.Array(PluginDiagnostic),
}) {}

const DeclaredPluginFailure = Schema.Union([
	PluginApprovalRequired,
	PluginConflictError,
	PluginNotFoundError,
	PluginRequestError,
	PluginFirstPartyAppRequired,
]);

const failureDetails: Record<
	Exclude<(typeof DeclaredPluginFailure.Type)["reason"]["code"], "ryot-upgrade-required">,
	Message
> = {
	"build-failed": kernelMessage("client.plugins.error.build-failed"),
	"system-plugin": kernelMessage("client.plugins.error.system-plugin"),
	"asset-forbidden": kernelMessage("client.plugins.error.asset-forbidden"),
	"plugin-not-found": kernelMessage("client.plugins.error.plugin-not-found"),
	"plugin-activated": kernelMessage("client.plugins.error.plugin-activated"),
	"home-view-hidden": kernelMessage("client.plugins.error.home-view-hidden"),
	"changes-conflict": kernelMessage("client.plugins.error.changes-conflict"),
	"rebuild-required": kernelMessage("client.plugins.error.rebuild-required"),
	"publisher-locked": kernelMessage("client.plugins.error.publisher-locked"),
	"capture-not-found": kernelMessage("client.plugins.error.capture-not-found"),
	"build-unavailable": kernelMessage("client.plugins.error.build-unavailable"),
	"validation-failed": kernelMessage("client.plugins.error.validation-failed"),
	"already-installed": kernelMessage("client.plugins.error.already-installed"),
	"entity-referenced": kernelMessage("client.plugins.error.entity-referenced"),
	"upload-unavailable": kernelMessage("client.plugins.error.upload-unavailable"),
	"publisher-mismatch": kernelMessage("client.plugins.error.publisher-mismatch"),
	"publisher-reserved": kernelMessage("client.plugins.error.publisher-reserved"),
	"operation-not-found": kernelMessage("client.plugins.error.operation-not-found"),
	"workflow-referenced": kernelMessage("client.plugins.error.workflow-referenced"),
	"home-view-not-found": kernelMessage("client.plugins.error.home-view-not-found"),
	"package-id-mismatch": kernelMessage("client.plugins.error.package-id-mismatch"),
	"draft-revision-stale": kernelMessage("client.plugins.error.draft-revision-stale"),
	"data-impact-too-large": kernelMessage("client.plugins.error.data-impact-too-large"),
	"saved-view-referenced": kernelMessage("client.plugins.error.saved-view-referenced"),
	"definition-referenced": kernelMessage("client.plugins.error.definition-referenced"),
	"source-revision-stale": kernelMessage("client.plugins.error.source-revision-stale"),
	"installation-not-found": kernelMessage("client.plugins.error.installation-not-found"),
	"integration-referenced": kernelMessage("client.plugins.error.integration-referenced"),
	"installation-not-ready": kernelMessage("client.plugins.error.installation-not-ready"),
	"activation-review-stale": kernelMessage("client.plugins.error.activation-review-stale"),
	"package-archive-invalid": kernelMessage("client.plugins.error.package-archive-invalid"),
	"invalid-operation-scope": kernelMessage("client.plugins.error.invalid-operation-scope"),
	"schema-evolution-failed": kernelMessage("client.plugins.error.schema-evolution-failed"),
	"reserved-system-identity": kernelMessage("client.plugins.error.reserved-system-identity"),
	"first-party-app-required": kernelMessage("client.plugins.error.first-party-app-required"),
	"recorded-history-at-risk": kernelMessage("client.plugins.error.recorded-history-at-risk"),
	"approval-in-ryot-required": kernelMessage("client.plugins.error.approval-in-ryot-required"),
	"operation-scope-not-found": kernelMessage("client.plugins.error.operation-scope-not-found"),
	"package-identity-conflict": kernelMessage("client.plugins.error.package-identity-conflict"),
	"data-used-by-other-plugins": kernelMessage("client.plugins.error.data-used-by-other-plugins"),
	"activation-review-too-large": kernelMessage("client.plugins.error.activation-review-too-large"),
	"pending-activation-not-found": kernelMessage(
		"client.plugins.error.pending-activation-not-found",
	),
	"unsupported-manifest-surface": kernelMessage(
		"client.plugins.error.unsupported-manifest-surface",
	),
	"home-view-renderer-unavailable": kernelMessage(
		"client.plugins.error.home-view-renderer-unavailable",
	),
	"referenced-definition-incompatible": kernelMessage(
		"client.plugins.error.referenced-definition-incompatible",
	),
};

const failureDetail = (failure: typeof DeclaredPluginFailure.Type) => {
	const { reason } = failure;
	if (reason.code === "ryot-upgrade-required") {
		return kernelMessage("client.plugins.error.ryot-upgrade-required", { release: reason.release });
	}
	if (reason.code !== "package-archive-invalid") {
		return failureDetails[reason.code];
	}
	if (reason.issue === "source-invalid") {
		return kernelMessage("client.plugins.error.archive-source-invalid");
	}
	return reason.issue.endsWith("-exceeded")
		? kernelMessage("client.plugins.error.archive-too-large")
		: failureDetails[reason.code];
};

const commandFailure = (cause: unknown) => {
	if (isEntitlementRequiredError(cause)) {
		return new PluginManagementError({
			diagnostics: [],
			reviewStale: false,
			detail: kernelMessage("client.plugins.error.pro-required"),
		});
	}
	if (cause instanceof AuthenticatedApiError && Schema.is(DeclaredPluginFailure)(cause.cause)) {
		const { reason } = cause.cause;
		return new PluginManagementError({
			detail: failureDetail(cause.cause),
			reviewStale: reason.code === "activation-review-stale",
			diagnostics: "diagnostics" in reason ? reason.diagnostics : [],
		});
	}
	return new PluginManagementError({
		diagnostics: [],
		reviewStale: false,
		detail: kernelMessage("client.plugins.error.command-failed"),
	});
};

export const errorDetail = (t: (message: Message) => Text, error: null | Error) =>
	error instanceof PluginManagementError ? t(error.detail) : error?.message;

export const errorDiagnostics = (error: null | Error): readonly PluginDiagnostic[] =>
	error instanceof PluginManagementError ? error.diagnostics : [];

export class PluginManagementService extends Context.Service<PluginManagementService>()(
	"@ryot-io/kernel-client/modules/plugins/management/service/PluginManagementService",
	{
		make: Effect.gen(function* () {
			const api = yield* PluginInstallationsApi;
			const downloads = yield* FileDownloads;
			const load = Effect.fn("PluginManagement.load")(
				function* (client: Pick<KernelRyotClient, "data">) {
					const installations = yield* loadInstallations(client);
					// A pending review this client can't read must not hide the installed plugins.
					const pendingActivations = yield* readAllPages((after) =>
						client.data.query(
							pluginPendingActivationsRecipe,
							{},
							{ pages: { activations: { after, limit: 100 } } },
						),
					).pipe(
						Effect.map(({ items }) => items),
						Effect.catch((error) =>
							Effect.logWarning("Pending plugin activations are unavailable", error).pipe(
								Effect.as([]),
							),
						),
					);
					const { items: workspaces } = yield* readAllPages((after) =>
						client.data.query(
							pluginDraftsRecipe,
							{},
							{ pages: { workspaces: { after, limit: 100 } } },
						),
					);
					const publisher = yield* client.data.query(pluginPublisherRecipe, {});
					return {
						publisher,
						workspaces,
						installations,
						pendingActivations,
					} satisfies ManagedPlugins;
				},
				Effect.mapError(
					() =>
						new PluginManagementError({
							diagnostics: [],
							reviewStale: false,
							detail: kernelMessage("client.plugins.error.load-failed"),
						}),
				),
			);
			const inspect = Effect.fn("PluginManagement.inspect")(
				(scope: ApiScope, request: PluginArchiveInspectionRequest) =>
					api
						.inspect(scope, {
							payload: {
								uploadToken: request.uploadToken,
								...(request.installation === undefined
									? {}
									: { installationId: request.installation.installationId }),
							},
						})
						.pipe(Effect.mapError(commandFailure)),
			);
			const run = (scope: ApiScope, action: PluginManagementAction) => {
				if (action.kind === "approve") {
					return api.approveActivation(scope, {
						params: { pendingActivationId: action.activation.id },
						payload: { reviewRevision: action.activation.reviewRevision },
					});
				}
				if (action.kind === "decline") {
					return api.declineActivation(scope, {
						params: {
							pendingActivationId: action.activation.id,
							reviewRevision: action.activation.reviewRevision,
						},
					});
				}
				if (action.kind === "discard") {
					return api.discardWorkspace(scope, {
						headers: {},
						params: {
							pluginId: action.workspace.pluginId,
							draftRevision: action.workspace.draftRevision,
						},
					});
				}
				if (action.kind === "export") {
					const { revision } = action;
					return api
						.createExportTicket(scope, {
							params: { pluginId: revision.pluginId, contentHash: revision.contentHash },
						})
						.pipe(
							Effect.flatMap((ticket) =>
								downloads.download({
									url: resolveApiUrl(scope.serverUrl, ticket.url),
									fileName: pluginExportFileName(revision.packageId),
								}),
							),
						);
				}
				if (action.kind === "publisher") {
					return api.setPublisher(scope, { payload: { publisher: action.publisher } });
				}
				if (action.kind === "install") {
					return api.install(scope, {
						payload: {
							config: action.config,
							approved: action.approved,
							uploadToken: action.uploadToken,
						},
					});
				}
				const installation = action.installation;
				const params = { installationId: installation.installationId };
				if (action.kind === "state") {
					return api.update(scope, { params, payload: { isHidden: action.isHidden } });
				}
				if (action.kind === "configure") {
					return api.update(scope, { params, payload: { config: action.config } });
				}
				if (action.kind === "package") {
					return api.updatePackage(scope, {
						params,
						payload: {
							config: action.config,
							approved: action.approved,
							uploadToken: action.uploadToken,
							contentHash: installation.contentHash,
						},
					});
				}
				return api.uninstall(scope, {
					params: { ...params, activationId: installation.activationId },
				});
			};
			const execute = Effect.fn("PluginManagement.execute")(function* (
				scope: ApiScope,
				action: PluginManagementAction,
			) {
				return yield* run(scope, action);
			}, Effect.mapError(commandFailure));
			return { load, inspect, execute };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const PluginManagementLive = PluginManagementService.layer.pipe(
	Layer.provide(Layer.merge(PluginInstallationsApi.layer, DownloadsLive)),
);

export const pluginManagementQuery = createRyotHostQuery<
	void,
	ManagedPlugins,
	KernelHostServices,
	PluginManagementError
>(
	({ client, hostServices }) => hostServices.runtime.runSync(PluginManagementService).load(client),
	{ hostServices: KernelHostServices },
);
export const pluginManagementMutation = createRyotHostMutation<
	PluginManagementAction,
	Effect.Success<ReturnType<PluginManagementService["Service"]["execute"]>>,
	KernelHostServices,
	PluginManagementError
>(
	({ input, hostServices }) =>
		hostServices.runtime.runSync(PluginManagementService).execute(hostServices.scope, input),
	{ hostServices: KernelHostServices },
);
export const pluginArchiveInspectionMutation = createRyotHostMutation<
	PluginArchiveInspectionRequest,
	PluginInspection,
	KernelHostServices,
	PluginManagementError
>(
	({ input, hostServices }) =>
		hostServices.runtime.runSync(PluginManagementService).inspect(hostServices.scope, input),
	{ hostServices: KernelHostServices },
);

/** The caller's installed plugins, as the management screen lists them. */
export const managedInstallationsQuery = createRyotQuery<
	void,
	readonly ManagedPluginInstallation[],
	PluginManagementError
>(({ client }) =>
	loadInstallations(client).pipe(
		Effect.mapError(
			() =>
				new PluginManagementError({
					diagnostics: [],
					reviewStale: false,
					detail: kernelMessage("client.plugins.error.load-failed"),
				}),
		),
	),
);
export const pluginSourceFilesQuery = createRyotQuery<
	{ readonly pluginId: string; readonly after: string | undefined },
	PluginDraftFilesPage,
	PluginManagementError
>(({ client, input: { after, pluginId } }) =>
	client.data
		.query(pluginDraftFilesRecipe, { pluginId }, { pages: { files: { after, limit: 100 } } })
		.pipe(
			Effect.mapError(
				() =>
					new PluginManagementError({
						diagnostics: [],
						reviewStale: false,
						detail: kernelMessage("client.plugins.source.load-failed"),
					}),
			),
		),
);
export const pluginSourceFileQuery = createRyotQuery<
	{ readonly path: string; readonly pluginId: string },
	undefined | { readonly path: string; readonly text: null | string }
>(({ input, client }) => client.data.query(pluginDraftFileRecipe, input));
