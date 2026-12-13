import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";

import { AuthMiddleware } from "../../auth-middleware";
import { SubmissionExpired } from "../../errors";
import { MutationPolicy } from "../../http-annotations";
import {
	PluginConflictError,
	PluginInvocationError,
	PluginInvokeResult,
	PluginNotFoundError,
	PluginOperationRejected,
	PluginRequestError,
} from "../plugins/schemas";
import { EraseNote, HistoryPage, HistoryRequest, PersonalNotes } from "./history";
import { AppChange, AppDirectory } from "./profiles";
import { QuestionEdit, QuestionLibrary, QuestionResult, QuestionRun } from "./questions";
import { RuleChange, RuleDraft, RuleLibrary, RulePreview } from "./rules";
import {
	ApplicationActionOptions,
	ApplicationActionReference,
	ApplicationActionUnavailable,
	ApplicationArrangement,
	ApplicationConflict,
	ApplicationHome,
	ApplicationHomeState,
	ApplicationPagePreference,
	ApplicationSummary,
	CaptureForm,
	CaptureOperation,
	CaptureRequest,
	EditForms,
	EditLayout,
	InvokeApplicationAction,
	PagePreferenceRequest,
	PinAction,
	ReplaceApplicationHome,
	ReplaceApplicationSelection,
	SummaryRequest,
	UndoApplicationHome,
	UpdatePagePreference,
} from "./schemas";
import {
	DesignAccess,
	DesignAccessQuery,
	PhotoData,
	PhotoId,
	PhotoRead,
	PhotoUpload,
	SetDesignAccess,
	SetTrackerAccess,
	TrackerAccess,
	TrackerAccessQuery,
	TrackerCatalog,
	TrackerEdit,
	TrackerFieldSets,
	TrackerFieldsQuery,
	TrackerMatches,
	TrackerPage,
	TrackerProposal,
	TrackerRead,
	TrackerResult,
	TrackerSearch,
	TrackerWrite,
	UpdateTrackerFields,
} from "./trackers";

const editErrors = [
	ApplicationConflict.pipe(HttpApiSchema.status(409)),
	ApplicationActionUnavailable.pipe(HttpApiSchema.status(404)),
	SubmissionExpired.pipe(HttpApiSchema.status(410)),
];

export const ApplicationsGroup = HttpApiGroup.make("applications")
	.annotate(OpenApi.Description, "Arrange and use the account's application.")
	.add(
		HttpApiEndpoint.get("ruleLibrary", "/application/rules", {
			error: editErrors,
			success: RuleLibrary,
		}).annotate(OpenApi.Description, "Inspect personal rules, recipients and delivery outcomes."),
		HttpApiEndpoint.post("previewRule", "/application/rules/preview", {
			error: editErrors,
			payload: RuleDraft,
			success: RulePreview,
		}).annotate(
			OpenApi.Description,
			"Check a proposed rule against history without sending anything.",
		),
		HttpApiEndpoint.post("changeRule", "/application/rules/change", {
			error: editErrors,
			payload: RuleChange,
			success: Schema.Struct({ id: Schema.String }),
		}).annotate(
			OpenApi.Description,
			"Enable a checked rule, pause it, reconcile its outcome or remove it.",
		),

		HttpApiEndpoint.get("appDirectory", "/application/apps", {
			error: editErrors,
			success: AppDirectory,
		}).annotate(OpenApi.Description, "List your applications and their launch settings."),
		HttpApiEndpoint.post("changeApp", "/application/apps", {
			error: editErrors,
			payload: AppChange,
			success: Schema.Struct({ id: Schema.String }),
		}).annotate(OpenApi.Description, "Create, edit or remove an application."),

		HttpApiEndpoint.get("questionLibrary", "/application/questions", {
			error: editErrors,
			success: QuestionLibrary,
		}).annotate(OpenApi.Description, "List question sources, saved questions and access."),
		HttpApiEndpoint.post("runQuestion", "/application/questions/run", {
			error: editErrors,
			payload: QuestionRun,
			success: QuestionResult,
		})
			.annotate(MutationPolicy, "read")
			.annotate(OpenApi.Description, "Evaluate a question over authorized history."),
		HttpApiEndpoint.post("editQuestions", "/application/questions/edit", {
			error: editErrors,
			payload: QuestionEdit,
			success: Schema.Struct({ revision: Schema.Int }),
		}).annotate(OpenApi.Description, "Save or remove a question or change question access."),
		HttpApiEndpoint.get("history", "/application/history", {
			error: editErrors,
			success: HistoryPage,
			query: HistoryRequest,
		}).annotate(
			OpenApi.Description,
			"Browse the signed-in person's history and private answers in occurrence order.",
		),
		HttpApiEndpoint.post("eraseNote", "/application/history/erase", {
			error: editErrors,
			payload: EraseNote,
			success: Schema.Struct({ erased: Schema.Literal(true) }),
		}).annotate(
			OpenApi.Description,
			"Erase the private answers of a deleted record after confirmation.",
		),
		HttpApiEndpoint.post("updateNotes", "/application/history/notes", {
			error: editErrors,
			payload: PersonalNotes,
			success: PersonalNotes,
		}).annotate(
			OpenApi.Description,
			"Save private field definitions and answers against a specific record revision.",
		),
		HttpApiEndpoint.post("captureOperation", "/application/capture", {
			payload: CaptureOperation,
			success: PluginInvokeResult,
			error: [
				...editErrors,
				PluginConflictError.pipe(HttpApiSchema.status(409)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				PluginRequestError.pipe(HttpApiSchema.status(400)),
				PluginOperationRejected.pipe(HttpApiSchema.status(422)),
				PluginInvocationError.pipe(HttpApiSchema.status(502)),
			],
		}).annotate(OpenApi.Description, "Record answers alongside the owning operation."),
		HttpApiEndpoint.post("captureForm", "/application/capture/form", {
			error: editErrors,
			payload: CaptureRequest,
			success: Schema.NullOr(CaptureForm),
		}).annotate(OpenApi.Description, "Resolve private questions for one operation."),
		HttpApiEndpoint.post("editLayout", "/application/layout", {
			error: editErrors,
			payload: EditLayout,
			success: ApplicationHomeState,
		}).annotate(OpenApi.Description, "Arrange Home independently of navigation."),
		HttpApiEndpoint.post("editForms", "/application/forms", {
			error: editErrors,
			payload: EditForms,
			success: ApplicationHomeState,
		}).annotate(OpenApi.Description, "Customize questions for one tracker and entry type."),
		HttpApiEndpoint.post("pinAction", "/application/trackers/pin", {
			error: editErrors,
			payload: PinAction,
			success: ApplicationHomeState,
		}).annotate(OpenApi.Description, "Pin or unpin an active tracker action on Home."),
		HttpApiEndpoint.get("trackerFields", "/application/trackers/fields", {
			error: editErrors,
			success: TrackerFieldSets,
			query: TrackerFieldsQuery,
		}).annotate(OpenApi.Description, "Read the questions available for a built-in tracker."),
		HttpApiEndpoint.post("updateTrackerFields", "/application/trackers/fields", {
			error: editErrors,
			success: TrackerFieldSets,
			payload: UpdateTrackerFields,
		}).annotate(OpenApi.Description, "Change personal questions without editing existing answers."),
		HttpApiEndpoint.get("searchTrackers", "/application/trackers/search", {
			error: editErrors,
			query: TrackerSearch,
			success: TrackerMatches,
		}).annotate(
			OpenApi.Description,
			"Find personal items and entries in the selected search scope.",
		),
		HttpApiEndpoint.get("designAccess", "/application/trackers/design-access", {
			error: editErrors,
			success: DesignAccess,
			query: DesignAccessQuery,
		}).annotate(OpenApi.Description, "Read the current design recipient for one tracker."),
		HttpApiEndpoint.post("setDesignAccess", "/application/trackers/design-access", {
			error: editErrors,
			success: DesignAccess,
			payload: SetDesignAccess,
		}).annotate(
			OpenApi.Description,
			"Replace or revoke one design grant after checking the tracker and access revisions.",
		),
		HttpApiEndpoint.get("trackerAccess", "/application/trackers/access", {
			error: editErrors,
			success: TrackerAccess,
			query: TrackerAccessQuery,
		}).annotate(OpenApi.Description, "Read the current recipient and shared fields for one entry."),
		HttpApiEndpoint.post("setTrackerAccess", "/application/trackers/access", {
			error: editErrors,
			success: TrackerAccess,
			payload: SetTrackerAccess,
		}).annotate(
			OpenApi.Description,
			"Replace or revoke one entry’s grant after checking the entry and access revisions.",
		),
		HttpApiEndpoint.get("trackers", "/application/trackers", {
			error: editErrors,
			success: TrackerCatalog,
		}).annotate(OpenApi.Description, "List active and archived tracker designs for this account."),
		HttpApiEndpoint.post("uploadPhoto", "/application/photo", {
			success: PhotoId,
			error: editErrors,
			payload: PhotoUpload,
		}).annotate(OpenApi.Description, "Store a private original and thumbnail for a journal entry."),
		HttpApiEndpoint.get("photo", "/application/photo", {
			query: PhotoRead,
			error: editErrors,
			success: PhotoData,
		}).annotate(OpenApi.Description, "Read a private original or thumbnail."),
		HttpApiEndpoint.get("trackerPage", "/application/tracker", {
			error: editErrors,
			query: TrackerRead,
			success: TrackerPage,
		}).annotate(
			OpenApi.Description,
			"Search items and entries or look up the preceding answer for an entry form.",
		),
		HttpApiEndpoint.post("previewTracker", "/application/trackers/preview", {
			error: editErrors,
			payload: TrackerEdit,
			success: TrackerProposal,
		}).annotate(
			OpenApi.Description,
			"Validate a tracker design and prepare an account-bound proposal without saving it.",
		),
		HttpApiEndpoint.post("applyTracker", "/application/trackers/apply", {
			error: editErrors,
			success: TrackerResult,
			payload: TrackerProposal,
		}).annotate(
			OpenApi.Description,
			"Apply the reviewed tracker design and its navigation change together.",
		),
		HttpApiEndpoint.post("writeTracker", "/application/trackers/write", {
			error: editErrors,
			payload: TrackerWrite,
			success: TrackerResult,
		}).annotate(
			OpenApi.Description,
			"Record or correct an entry, rename an item or merge items of the same type.",
		),
		HttpApiEndpoint.get("pagePreference", "/application/page-preference", {
			error: editErrors,
			query: PagePreferenceRequest,
			success: Schema.NullOr(ApplicationPagePreference),
		}).annotate(OpenApi.Description, "Read the layout and sort order for an authorized page."),
		HttpApiEndpoint.put("updatePagePreference", "/application/page-preference", {
			payload: UpdatePagePreference,
			success: ApplicationPagePreference,
			error: ApplicationActionUnavailable.pipe(HttpApiSchema.status(404)),
		}).annotate(
			OpenApi.Description,
			"Save an explicit page preference independently of navigation edits.",
		),
		HttpApiEndpoint.get("arrangement", "/application/arrangement", {
			error: editErrors,
			success: ApplicationArrangement,
		}).annotate(
			OpenApi.Description,
			"Read the account’s ordered destinations, including unresolved placements and available choices.",
		),
	)
	.add(
		HttpApiEndpoint.get("appDirectory", "/application/apps", {
			error: editErrors,
			success: AppDirectory,
		}).annotate(OpenApi.Description, "List your applications and their launch settings."),
		HttpApiEndpoint.post("changeApp", "/application/apps", {
			error: editErrors,
			payload: AppChange,
			success: Schema.Struct({ id: Schema.String }),
		}).annotate(OpenApi.Description, "Create, edit or remove an application."),

		HttpApiEndpoint.get("summary", "/application/summary", {
			query: SummaryRequest,
			success: ApplicationSummary,
			error: ApplicationActionUnavailable.pipe(HttpApiSchema.status(404)),
		}).annotate(OpenApi.Description, "Read the latest item for a selected destination."),
	)
	.add(
		HttpApiEndpoint.get("appDirectory", "/application/apps", {
			error: editErrors,
			success: AppDirectory,
		}).annotate(OpenApi.Description, "List your applications and their launch settings."),
		HttpApiEndpoint.post("changeApp", "/application/apps", {
			error: editErrors,
			payload: AppChange,
			success: Schema.Struct({ id: Schema.String }),
		}).annotate(OpenApi.Description, "Create, edit or remove an application."),

		HttpApiEndpoint.put("replaceSelection", "/application/selection", {
			error: editErrors,
			success: ApplicationHomeState,
			payload: ReplaceApplicationSelection,
		}).annotate(
			OpenApi.Description,
			"Arrange destinations or return to defaults without changing installation settings.",
		),
	)
	.add(
		HttpApiEndpoint.get("appDirectory", "/application/apps", {
			error: editErrors,
			success: AppDirectory,
		}).annotate(OpenApi.Description, "List your applications and their launch settings."),
		HttpApiEndpoint.post("changeApp", "/application/apps", {
			error: editErrors,
			payload: AppChange,
			success: Schema.Struct({ id: Schema.String }),
		}).annotate(OpenApi.Description, "Create, edit or remove an application."),

		HttpApiEndpoint.get("get", "/application", {
			error: editErrors,
			success: ApplicationHome,
		}).annotate(
			OpenApi.Description,
			"Read Home shortcuts and the actions available to this account.",
		),
	)
	.add(
		HttpApiEndpoint.get("appDirectory", "/application/apps", {
			error: editErrors,
			success: AppDirectory,
		}).annotate(OpenApi.Description, "List your applications and their launch settings."),
		HttpApiEndpoint.post("changeApp", "/application/apps", {
			error: editErrors,
			payload: AppChange,
			success: Schema.Struct({ id: Schema.String }),
		}).annotate(OpenApi.Description, "Create, edit or remove an application."),

		HttpApiEndpoint.put("replaceHome", "/application/home", {
			error: editErrors,
			success: ApplicationHomeState,
			payload: ReplaceApplicationHome,
		}).annotate(
			OpenApi.Description,
			"Replace the shortcuts on Home if the expected revision is current.",
		),
	)
	.add(
		HttpApiEndpoint.get("appDirectory", "/application/apps", {
			error: editErrors,
			success: AppDirectory,
		}).annotate(OpenApi.Description, "List your applications and their launch settings."),
		HttpApiEndpoint.post("changeApp", "/application/apps", {
			error: editErrors,
			payload: AppChange,
			success: Schema.Struct({ id: Schema.String }),
		}).annotate(OpenApi.Description, "Create, edit or remove an application."),

		HttpApiEndpoint.post("undoHome", "/application/home/undo", {
			error: editErrors,
			payload: UndoApplicationHome,
			success: ApplicationHomeState,
		}).annotate(
			OpenApi.Description,
			"Restore the previous Home arrangement without changing recorded entries.",
		),
	)
	.add(
		HttpApiEndpoint.get("appDirectory", "/application/apps", {
			error: editErrors,
			success: AppDirectory,
		}).annotate(OpenApi.Description, "List your applications and their launch settings."),
		HttpApiEndpoint.post("changeApp", "/application/apps", {
			error: editErrors,
			payload: AppChange,
			success: Schema.Struct({ id: Schema.String }),
		}).annotate(OpenApi.Description, "Create, edit or remove an application."),

		HttpApiEndpoint.get("actionOptions", "/application/action-options", {
			query: ApplicationActionReference,
			success: ApplicationActionOptions,
			error: ApplicationActionUnavailable.pipe(HttpApiSchema.status(404)),
		}).annotate(OpenApi.Description, "List the available choices and units for a numeric action."),
	)
	.add(
		HttpApiEndpoint.get("appDirectory", "/application/apps", {
			error: editErrors,
			success: AppDirectory,
		}).annotate(OpenApi.Description, "List your applications and their launch settings."),
		HttpApiEndpoint.post("changeApp", "/application/apps", {
			error: editErrors,
			payload: AppChange,
			success: Schema.Struct({ id: Schema.String }),
		}).annotate(OpenApi.Description, "Create, edit or remove an application."),

		HttpApiEndpoint.post("invokeAction", "/application/actions", {
			success: PluginInvokeResult,
			payload: InvokeApplicationAction,
			error: [
				...editErrors,
				PluginConflictError.pipe(HttpApiSchema.status(409)),
				PluginNotFoundError.pipe(HttpApiSchema.status(404)),
				PluginRequestError.pipe(HttpApiSchema.status(400)),
				PluginOperationRejected.pipe(HttpApiSchema.status(422)),
				PluginInvocationError.pipe(HttpApiSchema.status(502)),
			],
		}).annotate(
			OpenApi.Description,
			"Submit a numeric entry through the owning plugin. Use the same submission ID when retrying an unconfirmed save.",
		),
	)
	.middleware(AuthMiddleware);
