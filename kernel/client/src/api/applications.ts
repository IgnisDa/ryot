import type { ContractRequest } from "@ryot-io/contract/client";
import { Context, Effect, Layer } from "effect";

import { AuthenticatedApi } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";

export class ApplicationsApi extends Context.Service<ApplicationsApi>()(
	"@ryot-io/kernel-client/api/applications/ApplicationsApi",
	{
		make: Effect.gen(function* () {
			const api = yield* AuthenticatedApi;
			return {
				get: (scope: ApiScope) => api.run(scope, (client) => client.applications.get()),
				journal: (scope: ApiScope) => api.run(scope, (client) => client.applications.journal()),
				trackers: (scope: ApiScope) => api.run(scope, (client) => client.applications.trackers()),
				arrangement: (scope: ApiScope) =>
					api.run(scope, (client) => client.applications.arrangement()),
				ruleLibrary: (scope: ApiScope) =>
					api.run(scope, (client) => client.applications.ruleLibrary()),
				appDirectory: (scope: ApiScope) =>
					api.run(scope, (client) => client.applications.appDirectory()),
				questionLibrary: (scope: ApiScope) =>
					api.run(scope, (client) => client.applications.questionLibrary()),
				photo: (scope: ApiScope, request: ContractRequest<"applications", "photo">) =>
					api.run(scope, (client) => client.applications.photo(request)),
				summary: (scope: ApiScope, request: ContractRequest<"applications", "summary">) =>
					api.run(scope, (client) => client.applications.summary(request)),
				history: (scope: ApiScope, request: ContractRequest<"applications", "history">) =>
					api.run(scope, (client) => client.applications.history(request)),
				undoHome: (scope: ApiScope, request: ContractRequest<"applications", "undoHome">) =>
					api.run(scope, (client) => client.applications.undoHome(request)),
				eraseNote: (scope: ApiScope, request: ContractRequest<"applications", "eraseNote">) =>
					api.run(scope, (client) => client.applications.eraseNote(request)),
				editForms: (scope: ApiScope, request: ContractRequest<"applications", "editForms">) =>
					api.run(scope, (client) => client.applications.editForms(request)),
				pinAction: (scope: ApiScope, request: ContractRequest<"applications", "pinAction">) =>
					api.run(scope, (client) => client.applications.pinAction(request)),
				changeApp: (scope: ApiScope, request: ContractRequest<"applications", "changeApp">) =>
					api.run(scope, (client) => client.applications.changeApp(request)),
				editLayout: (scope: ApiScope, request: ContractRequest<"applications", "editLayout">) =>
					api.run(scope, (client) => client.applications.editLayout(request)),
				changeRule: (scope: ApiScope, request: ContractRequest<"applications", "changeRule">) =>
					api.run(scope, (client) => client.applications.changeRule(request)),
				runQuestion: (scope: ApiScope, request: ContractRequest<"applications", "runQuestion">) =>
					api.run(scope, (client) => client.applications.runQuestion(request)),
				captureForm: (scope: ApiScope, request: ContractRequest<"applications", "captureForm">) =>
					api.run(scope, (client) => client.applications.captureForm(request)),
				updateNotes: (scope: ApiScope, request: ContractRequest<"applications", "updateNotes">) =>
					api.run(scope, (client) => client.applications.updateNotes(request)),
				uploadPhoto: (scope: ApiScope, request: ContractRequest<"applications", "uploadPhoto">) =>
					api.run(scope, (client) => client.applications.uploadPhoto(request)),
				trackerPage: (scope: ApiScope, request: ContractRequest<"applications", "trackerPage">) =>
					api.run(scope, (client) => client.applications.trackerPage(request)),
				replaceHome: (scope: ApiScope, request: ContractRequest<"applications", "replaceHome">) =>
					api.run(scope, (client) => client.applications.replaceHome(request)),
				previewRule: (scope: ApiScope, request: ContractRequest<"applications", "previewRule">) =>
					api.run(scope, (client) => client.applications.previewRule(request)),
				writeTracker: (scope: ApiScope, request: ContractRequest<"applications", "writeTracker">) =>
					api.run(scope, (client) => client.applications.writeTracker(request)),
				applyTracker: (scope: ApiScope, request: ContractRequest<"applications", "applyTracker">) =>
					api.run(scope, (client) => client.applications.applyTracker(request)),
				invokeAction: (scope: ApiScope, request: ContractRequest<"applications", "invokeAction">) =>
					api.run(scope, (client) => client.applications.invokeAction(request)),
				designAccess: (scope: ApiScope, request: ContractRequest<"applications", "designAccess">) =>
					api.run(scope, (client) => client.applications.designAccess(request)),
				applyTemplate: (
					scope: ApiScope,
					request: ContractRequest<"applications", "applyTemplate">,
				) => api.run(scope, (client) => client.applications.applyTemplate(request)),
				editQuestions: (
					scope: ApiScope,
					request: ContractRequest<"applications", "editQuestions">,
				) => api.run(scope, (client) => client.applications.editQuestions(request)),
				trackerFields: (
					scope: ApiScope,
					request: ContractRequest<"applications", "trackerFields">,
				) => api.run(scope, (client) => client.applications.trackerFields(request)),
				trackerAccess: (
					scope: ApiScope,
					request: ContractRequest<"applications", "trackerAccess">,
				) => api.run(scope, (client) => client.applications.trackerAccess(request)),
				actionOptions: (
					scope: ApiScope,
					request: ContractRequest<"applications", "actionOptions">,
				) => api.run(scope, (client) => client.applications.actionOptions(request)),
				addJournalNote: (
					scope: ApiScope,
					request: ContractRequest<"applications", "addJournalNote">,
				) => api.run(scope, (client) => client.applications.addJournalNote(request)),
				exportTemplate: (
					scope: ApiScope,
					request: ContractRequest<"applications", "exportTemplate">,
				) => api.run(scope, (client) => client.applications.exportTemplate(request)),
				searchTrackers: (
					scope: ApiScope,
					request: ContractRequest<"applications", "searchTrackers">,
				) => api.run(scope, (client) => client.applications.searchTrackers(request)),
				previewTracker: (
					scope: ApiScope,
					request: ContractRequest<"applications", "previewTracker">,
				) => api.run(scope, (client) => client.applications.previewTracker(request)),
				pagePreference: (
					scope: ApiScope,
					request: ContractRequest<"applications", "pagePreference">,
				) => api.run(scope, (client) => client.applications.pagePreference(request)),
				previewTemplate: (
					scope: ApiScope,
					request: ContractRequest<"applications", "previewTemplate">,
				) => api.run(scope, (client) => client.applications.previewTemplate(request)),
				setDesignAccess: (
					scope: ApiScope,
					request: ContractRequest<"applications", "setDesignAccess">,
				) => api.run(scope, (client) => client.applications.setDesignAccess(request)),
				setTrackerAccess: (
					scope: ApiScope,
					request: ContractRequest<"applications", "setTrackerAccess">,
				) => api.run(scope, (client) => client.applications.setTrackerAccess(request)),
				replaceSelection: (
					scope: ApiScope,
					request: ContractRequest<"applications", "replaceSelection">,
				) => api.run(scope, (client) => client.applications.replaceSelection(request)),
				updateTrackerFields: (
					scope: ApiScope,
					request: ContractRequest<"applications", "updateTrackerFields">,
				) => api.run(scope, (client) => client.applications.updateTrackerFields(request)),
				updatePagePreference: (
					scope: ApiScope,
					request: ContractRequest<"applications", "updatePagePreference">,
				) => api.run(scope, (client) => client.applications.updatePagePreference(request)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
