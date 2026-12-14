import { AuthorizationContext, CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { ApplicationActionUnavailable } from "@ryot-io/contract/modules/applications/schemas";
import { isFirstPartyCredential } from "@ryot-io/contract/oauth";
import { Effect } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { ApplicationsService } from "./service";

const privateAccess = Effect.gen(function* () {
	const authorization = yield* AuthorizationContext;
	if (!isFirstPartyCredential(authorization.credential)) {
		return yield* new ApplicationActionUnavailable({ reason: { code: "action-unavailable" } });
	}
	return yield* CurrentUser;
});
export const ApplicationsRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"applications",
	(handlers) =>
		handlers
			.handle("appDirectory", () =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.appDirectory(yield* privateAccess)
						.pipe(dieOnDbError);
				}),
			)
			.handle("ruleLibrary", () =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.ruleLibrary(yield* privateAccess)
						.pipe(dieOnDbError);
				}),
			)
			.handle("questionLibrary", () =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.questionLibrary(yield* privateAccess)
						.pipe(dieOnDbError);
				}),
			)
			.handle("runQuestion", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.runQuestion(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("exportTemplate", ({ query }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.exportTemplate(yield* privateAccess, query.trackerId)
						.pipe(dieOnDbError);
				}),
			)
			.handle("previewTemplate", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.previewTemplate(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("applyTemplate", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.applyTemplate(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("changeApp", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.changeApp(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("changeRule", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.changeRule(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("previewRule", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.previewRule(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("editQuestions", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.editQuestions(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("journal", () =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.journal(yield* privateAccess, yield* AuthorizationContext)
						.pipe(dieOnDbError);
				}),
			)
			.handle("history", ({ query }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.history((yield* privateAccess).id, query)
						.pipe(dieOnDbError);
				}),
			)
			.handle("eraseNote", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.eraseNote(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("updateNotes", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.updateNotes(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("editLayout", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.edit(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("editForms", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.edit(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("captureForm", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.captureForm(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("pinAction", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.edit(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("trackerFields", ({ query }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.trackerFields(yield* privateAccess, query)
						.pipe(dieOnDbError);
				}),
			)
			.handle("updateTrackerFields", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.updateTrackerFields(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("searchTrackers", ({ query }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.searchTrackers(yield* privateAccess, query)
						.pipe(dieOnDbError);
				}),
			)
			.handle("designAccess", ({ query }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.designAccess(yield* privateAccess, query.trackerId)
						.pipe(dieOnDbError);
				}),
			)
			.handle("setDesignAccess", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.setDesignAccess(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("trackerAccess", ({ query }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.trackerAccess(yield* privateAccess, query.entryId)
						.pipe(dieOnDbError);
				}),
			)
			.handle("setTrackerAccess", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.setTrackerAccess(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("trackers", () =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.trackers(yield* privateAccess)
						.pipe(dieOnDbError);
				}),
			)
			.handle("photo", ({ query }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.photo(yield* privateAccess, query)
						.pipe(dieOnDbError);
				}),
			)
			.handle("uploadPhoto", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.uploadPhoto(yield* privateAccess, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("trackerPage", ({ query }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.trackerPage(yield* privateAccess, query)
						.pipe(dieOnDbError);
				}),
			)
			.handle("previewTracker", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.previewTracker(yield* privateAccess, payload, "owner")
						.pipe(dieOnDbError);
				}),
			)
			.handle("applyTracker", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.commitTracker(yield* privateAccess, payload, "owner")
						.pipe(dieOnDbError);
				}),
			)
			.handle("addJournalNote", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.commitTracker(yield* privateAccess, payload, "owner")
						.pipe(dieOnDbError);
				}),
			)
			.handle("writeTracker", ({ payload }) =>
				Effect.gen(function* () {
					return yield* (yield* ApplicationsService)
						.commitTracker(yield* privateAccess, payload, "owner")
						.pipe(dieOnDbError);
				}),
			)
			.handle("get", () =>
				Effect.gen(function* () {
					const user = yield* privateAccess;
					return yield* (yield* ApplicationsService).get(user).pipe(dieOnDbError);
				}),
			)
			.handle("replaceSelection", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* privateAccess;
					return yield* (yield* ApplicationsService).edit(user, payload).pipe(dieOnDbError);
				}),
			)
			.handle("pagePreference", ({ query }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService)
						.pagePreference(user, query.href)
						.pipe(dieOnDbError);
				}),
			)
			.handle("updatePagePreference", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService)
						.updatePagePreference(user, payload)
						.pipe(dieOnDbError);
				}),
			)
			.handle("arrangement", () =>
				Effect.gen(function* () {
					const user = yield* privateAccess;
					return yield* (yield* ApplicationsService).arrangement(user).pipe(dieOnDbError);
				}),
			)
			.handle("summary", ({ query }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					return yield* (yield* ApplicationsService)
						.summary(user, query.key, yield* AuthorizationContext)
						.pipe(dieOnDbError);
				}),
			)
			.handle("replaceHome", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* privateAccess;
					return yield* (yield* ApplicationsService).edit(user, payload).pipe(dieOnDbError);
				}),
			)
			.handle("undoHome", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* privateAccess;
					return yield* (yield* ApplicationsService).edit(user, payload).pipe(dieOnDbError);
				}),
			)
			.handle("actionOptions", ({ query }) =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const authorization = yield* AuthorizationContext;
					return yield* (yield* ApplicationsService)
						.actionOptions(user, query, authorization)
						.pipe(dieOnDbError);
				}),
			)
			.handle("captureOperation", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* privateAccess;
					const request = yield* HttpServerRequest.HttpServerRequest;
					return yield* (yield* ApplicationsService)
						.captureOperation(user, payload, {
							headers: request.headers,
							credentialTarget: { method: request.method },
						})
						.pipe(dieOnDbError);
				}),
			)
			.handle("invokeAction", ({ payload }) =>
				Effect.gen(function* () {
					const user = yield* privateAccess;
					const request = yield* HttpServerRequest.HttpServerRequest;
					return yield* (yield* ApplicationsService)
						.invokeAction(user, payload, {
							headers: request.headers,
							credentialTarget: { method: request.method },
						})
						.pipe(dieOnDbError);
				}),
			),
);
