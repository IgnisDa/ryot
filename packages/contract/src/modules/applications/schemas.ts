import { DisplayText, Message } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { PluginPackageId } from "../../schema/brands";
import { IsoUtcString, strictStruct } from "../../schema/utils";
import { EntityBrowserLayout } from "../saved-views/schemas";
import { SetupChange } from "./changes";
import { TrackerAnswer, TrackerField } from "./trackers";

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

const submissionFields = {
	submittedAt: IsoUtcString,
	idempotencyKey: Schema.NonEmptyString.check(Schema.isMaxLength(96)),
};

export const ApplicationHomeState = strictStruct({
	revision: Revision,
	home: ApplicationShortcuts,
	applicationId: Schema.NonEmptyString,
	latestChange: Schema.NullOr(SetupChange),
});
export type ApplicationHomeState = typeof ApplicationHomeState.Type;

export const ApplicationHome = strictStruct({
	...ApplicationHomeState.fields,
	actions: Schema.Array(strictStruct({ title: Message, action: ApplicationActionReference })),
});

const editFields = { ...submissionFields, expectedRevision: Revision };

const destinationKey = Schema.NonEmptyString.check(Schema.isMaxLength(1024));
export const DestinationKeys = Schema.Array(destinationKey).check(
	Schema.isMaxLength(256),
	Schema.makeFilter((keys) => new Set(keys).size === keys.length),
);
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
const formFields = { presets, key: destinationKey };
export const EditForms = strictStruct({ ...editFields, ...formFields });
export const FormSets = Schema.Array(strictStruct(formFields)).check(Schema.isMaxLength(256));
export const Presentation = strictStruct({ forms: FormSets });
export type Presentation = typeof Presentation.Type;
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
	search: Schema.Array(Schema.String),
	packageId: Schema.NullOr(PluginPackageId),
	installationId: Schema.NullOr(Schema.String),
	kind: Schema.Literals(["view", "collection", "overview", "tracker", "shared-pages"]),
	/** Set for a plugin's page. `secondary` marks one people browse now and then rather than record in. */
	plugin: Schema.optionalKey(
		strictStruct({ name: DisplayText, secondary: Schema.optionalKey(Schema.Boolean) }),
	),
	tracker: Schema.optionalKey(
		strictStruct({
			actionHref: Schema.String,
			suggested: Schema.optionalKey(Schema.Boolean),
			action: Schema.optionalKey(Schema.NonEmptyString),
		}),
	),
});
export type ApplicationDestination = typeof ApplicationDestination.Type;
export const ApplicationArrangement = strictStruct({
	revision: Revision,
	selection: ApplicationSelection,
	forms: Schema.optionalKey(FormSets),
	applicationId: Schema.NonEmptyString,
	active: Schema.Array(destinationKey),
	catalog: Schema.Array(ApplicationDestination),
	pinnedActions: Schema.optionalKey(DestinationKeys),
});
export const ReplaceApplicationSelection = strictStruct({
	...editFields,
	selection: ApplicationSelection,
});
export const ReplaceApplicationHome = strictStruct({ ...editFields, home: ApplicationShortcuts });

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
		code: Schema.Literals(["application-stale", "submission-key-conflict", "change-superseded"]),
	}),
}) {}

export const Customization = Schema.Union([
	strictStruct({
		remove: Schema.Boolean,
		optionId: Schema.NonEmptyString,
		kind: Schema.Literal("shortcut"),
		action: ApplicationActionReference,
	}),
	strictStruct({ key: destinationKey, pinned: Schema.Boolean, kind: Schema.Literal("pin") }),
	strictStruct({
		preset: FormPreset,
		key: destinationKey,
		remove: Schema.Boolean,
		kind: Schema.Literal("form"),
		fields: Schema.Array(TrackerField).check(Schema.isMaxLength(32)),
	}),
]);
export type Customization = typeof Customization.Type;
export const CustomizationProposal = strictStruct({
	title: Schema.String,
	change: Customization,
	submittedAt: IsoUtcString,
	expectedRevision: Revision,
	unit: Schema.NullOr(Schema.String),
	fingerprint: Schema.NonEmptyString,
});
export type CustomizationProposal = typeof CustomizationProposal.Type;
