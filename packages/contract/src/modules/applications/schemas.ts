import { DisplayText, Message } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { EntityId, PluginPackageId } from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { IsoUtcString, strictStruct } from "../../schema/utils";
import { EntityBrowserLayout } from "../saved-views/schemas";
import { TrackerAnswer, TrackerAnswers, TrackerField } from "./trackers";

export const ApplicationActionReference = strictStruct({
	packageId: PluginPackageId,
	operationSlug: Schema.NonEmptyString,
	installationId: Schema.NonEmptyString,
});
export type ApplicationActionReference = typeof ApplicationActionReference.Type;

const presetId = Schema.NonEmptyString.check(Schema.isMaxLength(96));
export const ApplicationShortcut = strictStruct({
	optionId: Schema.NonEmptyString,
	action: ApplicationActionReference,
	presetId: Schema.optionalKey(presetId),
	id: Schema.NonEmptyString.check(Schema.isMaxLength(96)),
});
export type ApplicationShortcut = typeof ApplicationShortcut.Type;

export const APPLICATION_SHORTCUT_LIMIT = 20;

export const ApplicationShortcuts = Schema.Array(ApplicationShortcut).check(
	Schema.isMaxLength(APPLICATION_SHORTCUT_LIMIT),
	Schema.makeFilter(
		(shortcuts) => new Set(shortcuts.map(({ id }) => id)).size === shortcuts.length,
	),
);

const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const ApplicationHomeState = strictStruct({
	revision: Revision,
	canUndo: Schema.Boolean,
	home: ApplicationShortcuts,
	applicationId: Schema.NonEmptyString,
});
export type ApplicationHomeState = typeof ApplicationHomeState.Type;

export const ApplicationHome = strictStruct({
	...ApplicationHomeState.fields,
	actions: Schema.Array(strictStruct({ title: Message, action: ApplicationActionReference })),
	undoTracker: Schema.optionalKey(
		strictStruct({
			name: Schema.String,
			kind: Schema.Literals(["create", "change", "archive", "restore"]),
		}),
	),
});

const submissionFields = {
	submittedAt: IsoUtcString,
	idempotencyKey: Schema.NonEmptyString.check(Schema.isMaxLength(96)),
};

const editFields = { ...submissionFields, expectedRevision: Revision };

const destinationKey = Schema.NonEmptyString.check(Schema.isMaxLength(1024));
export const DestinationKeys = Schema.Array(destinationKey).check(
	Schema.isMaxLength(256),
	Schema.makeFilter((keys) => new Set(keys).size === keys.length),
);
const section = Schema.Literals(["actions", "shortcuts", "summaries", "pages"]);
export const HomeLayout = strictStruct({
	pages: Schema.NullOr(DestinationKeys),
	actions: Schema.NullOr(DestinationKeys),
	summaries: Schema.NullOr(DestinationKeys),
	mode: Schema.Literals(["journal", "focused", "empty"]),
	sections: Schema.Array(section).check(
		Schema.makeFilter((rows) => new Set(rows).size === rows.length),
	),
});
export type HomeLayout = typeof HomeLayout.Type;
export const EditLayout = strictStruct({ ...editFields, layout: HomeLayout });
export const FormRule = strictStruct({
	fieldId: presetId,
	hidden: Schema.Boolean,
	required: Schema.Boolean,
	initial: Schema.NullOr(TrackerAnswer),
	when: Schema.NullOr(strictStruct({ fieldId: presetId, value: TrackerAnswer })),
});
export type FormRule = typeof FormRule.Type;
export const FormPreset = strictStruct({
	id: presetId,
	name: Schema.Trimmed.check(Schema.isMaxLength(120)),
	rules: Schema.Array(FormRule).check(Schema.isMaxLength(32)),
});
export type FormPreset = typeof FormPreset.Type;
const presets = Schema.Array(FormPreset).check(Schema.isMaxLength(8));
const formFields = { presets, key: destinationKey, scope: Schema.NonEmptyString };
export const EditForms = strictStruct({ ...editFields, ...formFields });
export const FormSets = Schema.Array(strictStruct(formFields)).check(Schema.isMaxLength(256));
export const Presentation = strictStruct({ forms: FormSets, layout: Schema.NullOr(HomeLayout) });
export type Presentation = typeof Presentation.Type;
export const CaptureAnswers = strictStruct({
	revision: Revision,
	key: destinationKey,
	answers: TrackerAnswers,
	scope: Schema.NonEmptyString,
	presetId: Schema.optionalKey(presetId),
});
export type CaptureAnswers = typeof CaptureAnswers.Type;
export const CaptureForm = strictStruct({
	...formFields,
	revision: Revision,
	title: Schema.String,
	fields: Schema.Array(TrackerField),
});
export type CaptureForm = typeof CaptureForm.Type;
export const CaptureRequest = strictStruct({
	input: JsonValue,
	packageId: PluginPackageId,
	operationSlug: Schema.NonEmptyString,
});
export const CaptureOperation = strictStruct({
	...CaptureRequest.fields,
	...submissionFields,
	capture: CaptureAnswers,
	contentHash: Schema.NonEmptyString,
});
export const ApplicationSelection = Schema.NullOr(DestinationKeys);
export const PinAction = strictStruct({
	...editFields,
	key: destinationKey,
	pinned: Schema.Boolean,
});
export type ApplicationSelection = typeof ApplicationSelection.Type;
export const ApplicationPagePreference = strictStruct({
	key: destinationKey,
	layout: Schema.NullOr(EntityBrowserLayout),
	sort: Schema.NullOr(Schema.NonEmptyString.check(Schema.isMaxLength(256))),
});
export type ApplicationPagePreference = typeof ApplicationPagePreference.Type;
export const ApplicationPagePreferences = Schema.Array(ApplicationPagePreference).check(
	Schema.makeFilter((items) => new Set(items.map((item) => item.key)).size === items.length),
);
export const PagePreferenceRequest = strictStruct({
	href: Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
});
export const UpdatePagePreference = strictStruct({
	key: destinationKey,
	sort: Schema.optionalKey(ApplicationPagePreference.fields.sort),
	layout: Schema.optionalKey(ApplicationPagePreference.fields.layout),
}).check(Schema.makeFilter((item) => item.layout !== undefined || item.sort !== undefined));
export const ApplicationDestination = strictStruct({
	name: DisplayText,
	key: destinationKey,
	icon: Schema.String,
	href: Schema.String,
	slug: Schema.String,
	summary: Schema.Boolean,
	search: Schema.Array(Schema.String),
	packageId: Schema.NullOr(PluginPackageId),
	installationId: Schema.NullOr(Schema.String),
	kind: Schema.Literals(["view", "collection", "overview", "tracker"]),
	tracker: Schema.optionalKey(
		strictStruct({
			fields: Schema.Boolean,
			actionHref: Schema.String,
			suggested: Schema.optionalKey(Schema.Boolean),
			captureOperation: Schema.optionalKey(Schema.NonEmptyString),
		}),
	),
});
export type ApplicationDestination = typeof ApplicationDestination.Type;
export const ApplicationArrangement = strictStruct({
	revision: Revision,
	canUndo: Schema.Boolean,
	selection: ApplicationSelection,
	forms: Schema.optionalKey(FormSets),
	applicationId: Schema.NonEmptyString,
	active: Schema.Array(destinationKey),
	layout: Schema.optionalKey(HomeLayout),
	catalog: Schema.Array(ApplicationDestination),
	pinnedActions: Schema.optionalKey(DestinationKeys),
	guidedNavigation: Schema.optionalKey(Schema.Boolean),
});
export const ApplicationSummary = strictStruct({
	item: Schema.NullOr(strictStruct({ entityId: EntityId, name: Schema.String })),
});
export const SummaryRequest = strictStruct({ key: destinationKey });
export const ReplaceApplicationSelection = strictStruct({
	...editFields,
	selection: ApplicationSelection,
});
export const ReplaceApplicationHome = strictStruct({ ...editFields, home: ApplicationShortcuts });

export const UndoApplicationHome = strictStruct(editFields);

export const NumericActionOption = strictStruct({
	id: Schema.NonEmptyString,
	name: Schema.NonEmptyString,
	unit: Schema.NullOr(Schema.String),
});
export type NumericActionOption = typeof NumericActionOption.Type;

export const ApplicationActionPin = strictStruct({
	revisionId: Schema.NonEmptyString,
	configRevisionId: Schema.NullOr(Schema.NonEmptyString),
});

export const ApplicationActionOptions = strictStruct({
	pin: ApplicationActionPin,
	options: Schema.Array(NumericActionOption),
});

const numericActionFields = {
	value: Schema.Finite,
	occurredAt: IsoUtcString,
	optionId: Schema.NonEmptyString,
};

export const NumericActionInput = strictStruct({
	...numericActionFields,
	submittedAt: IsoUtcString,
	submissionId: submissionFields.idempotencyKey,
});

export const InvokeApplicationAction = strictStruct({
	capture: Schema.optionalKey(CaptureAnswers),
	...numericActionFields,
	...submissionFields,
	pin: ApplicationActionPin,
	action: ApplicationActionReference,
});

export class ApplicationActionUnavailable extends Schema.TaggedError<
	ApplicationActionUnavailable,
	{ readonly brand: unique symbol }
>()("ApplicationActionUnavailable", {
	reason: Schema.Struct({ code: Schema.Literal("action-unavailable") }),
}) {}

export class ApplicationConflict extends Schema.TaggedError<
	ApplicationConflict,
	{ readonly brand: unique symbol }
>()("ApplicationConflict", {
	reason: Schema.Struct({
		code: Schema.Literals(["application-stale", "submission-key-conflict", "nothing-to-undo"]),
	}),
}) {}

export const Customization = Schema.Union([
	strictStruct({
		remove: Schema.Boolean,
		optionId: Schema.NonEmptyString,
		kind: Schema.Literal("shortcut"),
		action: ApplicationActionReference,
		presetId: Schema.optionalKey(presetId),
	}),
	strictStruct({ key: destinationKey, pinned: Schema.Boolean, kind: Schema.Literal("pin") }),
	strictStruct({ layout: HomeLayout, kind: Schema.Literal("layout") }),
	strictStruct({
		key: destinationKey,
		scope: Schema.NonEmptyString,
		kind: Schema.Literal("fields"),
		fields: Schema.Array(TrackerField).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
	}),
	strictStruct({
		preset: FormPreset,
		key: destinationKey,
		remove: Schema.Boolean,
		kind: Schema.Literal("form"),
		scope: Schema.NonEmptyString,
		fields: Schema.Array(TrackerField).check(Schema.isMaxLength(32)),
	}),
	strictStruct({ kind: Schema.Literal("undo") }),
]);
export type Customization = typeof Customization.Type;
export const CustomizationProposal = strictStruct({
	title: Schema.String,
	change: Customization,
	submittedAt: IsoUtcString,
	expectedRevision: Revision,
	pages: Schema.Array(Schema.String),
	unit: Schema.NullOr(Schema.String),
	fingerprint: Schema.NonEmptyString,
	actions: Schema.Array(Schema.String),
	summaries: Schema.Array(Schema.String),
});
export type CustomizationProposal = typeof CustomizationProposal.Type;
