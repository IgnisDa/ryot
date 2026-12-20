import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { streamDownloadResponse } from "#platform/http/download-response";
import { ticketUrl } from "#platform/storage/signed-tickets";

import { ImportRunCancellationService } from "./cancellation-service";
import { ImportsService } from "./service";

export const ImportsRoutesLive = HttpApiBuilder.group(RyotHttpApi, "imports", (handlers) =>
	handlers
		.handle("createRun", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* ImportsService;
				return yield* service.startImportRun(user, payload).pipe(dieOnDbError);
			}),
		)
		.handle("cancelRun", ({ params }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* ImportRunCancellationService;
				return yield* service
					.cancelRun({ userId: user.id, runId: params.runId })
					.pipe(dieOnDbError);
			}),
		)
		.handle("deleteRun", ({ params }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* ImportsService;
				return yield* service.removeImportRun(user, params.runId).pipe(dieOnDbError);
			}),
		)
		.handle("createFailuresDownloadTicket", ({ params }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const service = yield* ImportsService;
				const ticket = yield* service
					.createFailuresDownloadTicket(user, params.runId)
					.pipe(dieOnDbError);
				return {
					url: ticketUrl(
						`/imports/runs/${encodeURIComponent(params.runId)}/failures/download`,
						ticket,
					),
				};
			}),
		),
);

export const ImportDownloadsRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"importDownloads",
	(handlers) =>
		handlers.handleRaw("downloadFailures", ({ query, params }) =>
			Effect.gen(function* () {
				const service = yield* ImportsService;
				const download = yield* service
					.downloadFailuresWithTicket(query.ticket, params.runId)
					.pipe(dieOnDbError);
				return streamDownloadResponse(download.stream, {
					fileName: download.fileName,
					contentType: "application/json; charset=utf-8",
				});
			}),
		),
);
