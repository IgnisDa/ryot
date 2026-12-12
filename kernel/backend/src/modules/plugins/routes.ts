import { AuthorizationContext, CurrentUser } from "@ryot-io/contract/auth-middleware";
import { AppContract } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { isFirstPartyCredential } from "@ryot-io/contract/oauth";
import { pluginPackageIdFromSegments } from "@ryot-io/contract/schema/brands";
import { Effect, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { streamDownloadResponse } from "#platform/http/download-response";

import { PluginCatalogHub } from "./catalog/events";
import { PluginMessageCatalogs } from "./catalog/messages";
import { PluginRevisionClients } from "./catalog/revision-client";
import { PluginInstallationService } from "./installations/service";
import { OperationsService } from "./operations/service";
import { PluginPublishers } from "./publishers/service";
import { PluginSources } from "./sources/service";
import { PluginWorkspaceService } from "./workspaces/service";

export const servePluginRevisionClient = Effect.fn("servePluginRevisionClient")(function* (
	input: Parameters<PluginRevisionClients["Service"]["forUser"]>[0],
) {
	const client = yield* (yield* PluginRevisionClients).forUser(input);
	return HttpServerResponse.jsonUnsafe(client, {
		headers: { "cache-control": "private, max-age=31536000, immutable" },
	});
});

export const PluginsRoutesLive = HttpApiBuilder.group(AppContract, "plugins", (handlers) =>
	handlers
		.handleRaw("events", () =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const hub = yield* PluginCatalogHub;
				return HttpServerResponse.stream(hub.stream(user.id), {
					headers: {
						connection: "keep-alive",
						"x-accel-buffering": "no",
						"cache-control": "no-cache",
						"content-type": "text/event-stream",
					},
				});
			}),
		)
		.handle("messages", ({ params }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const catalogs = yield* PluginMessageCatalogs;
				return yield* catalogs.forUser(user.id, params.locale).pipe(dieOnDbError);
			}),
		)
		.handleRaw("revisionClient", ({ params }) =>
			Effect.flatMap(CurrentUser, (user) =>
				servePluginRevisionClient({
					userId: user.id,
					pluginId: params.pluginId,
					contentHash: params.contentHash,
				}),
			).pipe(dieOnDbError),
		)
		.handle("createExportTicket", ({ params }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const sources = yield* PluginSources;
				const { url } = yield* sources.exportUrl({ ...params, userId: user.id }).pipe(dieOnDbError);
				return { url };
			}),
		)
		.handle("inspect", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* PluginInstallationService;
				return yield* service
					.inspectPrivatePlugin({ ...payload, userId: user.id })
					.pipe(dieOnDbError);
			}),
		)
		.handle("install", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				const service = yield* PluginInstallationService;
				return yield* service
					.installPrivatePlugin({
						userId: user.id,
						config: payload.config,
						approved: payload.approved,
						uploadToken: payload.uploadToken,
						approver: isFirstPartyCredential(authorization.credential),
					})
					.pipe(dieOnDbError);
			}),
		)
		.handle("update", ({ params, payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				const service = yield* PluginInstallationService;
				return yield* service
					.updatePrivatePlugin({
						userId: user.id,
						config: payload.config,
						approved: payload.approved,
						contentHash: payload.contentHash,
						uploadToken: payload.uploadToken,
						installationId: params.installationId,
						approver: isFirstPartyCredential(authorization.credential),
					})
					.pipe(dieOnDbError);
			}),
		)
		.handle("push", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* PluginInstallationService;
				return yield* service
					.pushPrivatePlugin({ userId: user.id, uploadToken: payload.uploadToken })
					.pipe(dieOnDbError);
			}),
		)
		.handle("setPublisher", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				const publishers = yield* PluginPublishers;
				yield* publishers
					.set({
						userId: user.id,
						publisher: payload.publisher,
						firstParty: isFirstPartyCredential(authorization.credential),
					})
					.pipe(dieOnDbError);
			}),
		)
		.handle("approveActivation", ({ params, payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				const service = yield* PluginInstallationService;
				return yield* service
					.approvePendingActivation({
						userId: user.id,
						reviewRevision: payload.reviewRevision,
						pendingActivationId: params.pendingActivationId,
						firstParty: isFirstPartyCredential(authorization.credential),
					})
					.pipe(dieOnDbError);
			}),
		)
		.handle("declineActivation", ({ params }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				const service = yield* PluginInstallationService;
				yield* service
					.declinePendingActivation({
						userId: user.id,
						reviewRevision: params.reviewRevision,
						pendingActivationId: params.pendingActivationId,
						firstParty: isFirstPartyCredential(authorization.credential),
					})
					.pipe(dieOnDbError);
			}),
		)
		.handle("discardWorkspace", ({ params, headers }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				const service = yield* PluginWorkspaceService;
				yield* service
					.discard(
						{
							userId: user.id,
							pluginId: params.pluginId,
							draftRevision: params.draftRevision,
							firstParty: isFirstPartyCredential(authorization.credential),
						},
						headers["idempotency-key"],
					)
					.pipe(dieOnDbError);
			}),
		)
		.handle("saveCapture", ({ params, payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				const service = yield* PluginWorkspaceService;
				return yield* service
					.saveCapture({
						...payload,
						userId: user.id,
						layout: params.layout,
						pluginId: params.pluginId,
						firstParty: isFirstPartyCredential(authorization.credential),
					})
					.pipe(dieOnDbError);
			}),
		)
		.handle("capture", ({ params }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const authorization = yield* AuthorizationContext;
				const service = yield* PluginWorkspaceService;
				return yield* service
					.captureImage({
						userId: user.id,
						captureId: params.captureId,
						firstParty: isFirstPartyCredential(authorization.credential),
					})
					.pipe(dieOnDbError);
			}),
		)
		.handle("uninstall", ({ params }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* PluginInstallationService;
				return yield* service
					.uninstallPlugin(user.id, params.installationId, params.activationId)
					.pipe(dieOnDbError);
			}),
		)
		.handle("updatePluginState", ({ params, payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* PluginInstallationService;
				return yield* service
					.updateInstallation(user.id, params.installationId, payload)
					.pipe(dieOnDbError);
			}),
		)
		.handle("setHomeView", ({ params, payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* PluginInstallationService;
				return yield* service
					.setHomeView(user.id, params.installationId, payload)
					.pipe(dieOnDbError);
			}),
		)
		.handle("saveUserSettings", ({ params, payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* PluginInstallationService;
				yield* service.saveUserSettings(user.id, params.installationId, payload).pipe(dieOnDbError);
			}),
		)
		.handle("resetUserSettings", ({ params }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* PluginInstallationService;
				yield* service
					.saveUserSettings(user.id, params.installationId, {}, true)
					.pipe(dieOnDbError);
			}),
		)
		.handle("invoke", ({ params, payload }) =>
			Effect.gen(function* () {
				const request = yield* HttpServerRequest.HttpServerRequest;
				const service = yield* OperationsService;
				return yield* service
					.invoke({
						payload: payload.payload,
						headers: request.headers,
						operationSlug: params.operationSlug,
						credentialTarget: { method: request.method },
						packageId: pluginPackageIdFromSegments(params),
						...(payload.contentHash === undefined ? {} : { contentHash: payload.contentHash }),
						...(payload.idempotencyKey === undefined
							? {}
							: { idempotencyKey: payload.idempotencyKey }),
						...(payload.submittedAt === undefined ? {} : { submittedAt: payload.submittedAt }),
					})
					.pipe(dieOnDbError);
			}),
		),
);

export const PluginDownloadsRoutesLive = HttpApiBuilder.group(
	AppContract,
	"pluginDownloads",
	(handlers) =>
		handlers.handleRaw("downloadExport", ({ query, params }) =>
			Effect.gen(function* () {
				const sources = yield* PluginSources;
				const download = yield* sources
					.exportWithTicket({ ...params, ticket: query.ticket })
					.pipe(dieOnDbError);
				return streamDownloadResponse(Stream.make(download.archive), {
					fileName: download.fileName,
					contentType: "application/zip",
					contentLength: download.archive.byteLength,
				});
			}),
		),
);
