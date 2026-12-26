import { DisplayText, Message } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { EntitySchemaSlug, SandboxProviderId } from "../../schema/brands";
import { JsonValue } from "../../schema/json";
import { PropertySchema } from "../../schema/property-schema";
import { strictStruct } from "../../schema/utils";
import { ListedEntity } from "../entities/schemas";
import { ManifestText } from "../plugins/manifest-text";

const ProviderEntityReference = strictStruct({
	externalId: Schema.String,
	providerId: SandboxProviderId,
	entitySchemaSlug: EntitySchemaSlug,
});
type ProviderEntityReference = typeof ProviderEntityReference.Type;

const providerLibraryEntryAction = <Text extends Schema.Top>(label: Text) =>
	strictStruct({
		label,
		icon: Schema.NonEmptyString,
		eventSchemaSlug: Schema.NullOr(Schema.NonEmptyString),
	});

/** The most entities one call of a bulk action's operation receives. */
export const LIBRARY_BULK_ACTION_BATCH = 20;

/** What a bulk action's operation is called with: the action's `key` and some of the picked entities. */
export const LibraryBulkActionInput = Schema.Struct({
	action: Schema.NonEmptyString,
	entitySchemaSlug: Schema.NonEmptyString,
	entityIds: Schema.NonEmptyArray(Schema.NonEmptyString).check(
		Schema.isMaxLength(LIBRARY_BULK_ACTION_BATCH),
	),
});

/** A button over several picked entities, which calls one of the plugin's operations for them. */
const libraryBulkAction = <Text extends Schema.Top>(text: Text) =>
	strictStruct({
		label: text,
		key: Schema.NonEmptyString,
		icon: Schema.NonEmptyString,
		/** What is lost, for an action that destroys something; the person confirms it first. */
		warning: Schema.optionalKey(text),
		operationSlug: Schema.NonEmptyString,
	});

const providerLibraryMembership = <Text extends Schema.Top>(label: Text) =>
	strictStruct({
		relationshipSlug: Schema.NonEmptyString,
		librarySchemaSlug: Schema.NonEmptyString,
		entryActions: Schema.Array(providerLibraryEntryAction(label)),
		bulkActions: Schema.optionalKey(Schema.Array(libraryBulkAction(label))),
	});
export const ProviderLibraryMembership = providerLibraryMembership(Message);
export type ProviderLibraryMembership = typeof ProviderLibraryMembership.Type;
export type ProviderLibraryEntryAction = ProviderLibraryMembership["entryActions"][number];
export type LibraryBulkAction = NonNullable<ProviderLibraryMembership["bulkActions"]>[number];
export const AuthoredProviderLibraryMembership = providerLibraryMembership(ManifestText);

export const ImportEntityBody = strictStruct({
	externalId: Schema.String,
	providerId: SandboxProviderId,
	entryEventSchemaSlug: Schema.optional(Schema.NonEmptyString),
});
export type ImportEntityBody = typeof ImportEntityBody.Type;

export const ImportEntityRunResult = Schema.Union([
	Schema.Struct({ status: Schema.Literal("queued") }).pipe(
		Schema.annotate({
			title: "Queued Import Run Result",
			identifier: "QueuedImportEntityRunResult",
		}),
	),
	Schema.Struct({ status: Schema.Literal("running") }).pipe(
		Schema.annotate({
			title: "Running Import Run Result",
			identifier: "RunningImportEntityRunResult",
		}),
	),
	Schema.Struct({ status: Schema.Literal("cancelled") }).pipe(
		Schema.annotate({
			title: "Cancelled Import Run Result",
			identifier: "CancelledImportEntityRunResult",
		}),
	),
	Schema.Struct({
		status: Schema.Literal("failed"),
		reason: Schema.Struct({
			code: Schema.Literal("import-failed"),
			stage: Schema.Literals([
				"population",
				"provider-import-automation",
				"entry-event",
				"unexpected",
			]),
		}),
	}).pipe(
		Schema.annotate({
			title: "Failed Import Run Result",
			identifier: "FailedImportEntityRunResult",
		}),
	),
	Schema.Struct({ data: ListedEntity, status: Schema.Literal("completed") }).pipe(
		Schema.annotate({
			title: "Completed Import Run Result",
			identifier: "CompletedImportEntityRunResult",
		}),
	),
]);
export type ImportEntityRunResult = typeof ImportEntityRunResult.Type;

export const SearchProviderEntitiesBody = strictStruct({
	query: Schema.String,
	providerId: SandboxProviderId,
	options: Schema.optional(Schema.Record(Schema.String, JsonValue)),
	page: Schema.Number.pipe(
		Schema.check(Schema.isInt()),
		Schema.check(Schema.isGreaterThanOrEqualTo(1)),
	),
	pageSize: Schema.Number.pipe(
		Schema.check(Schema.isInt()),
		Schema.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
	),
});
export type SearchProviderEntitiesBody = typeof SearchProviderEntitiesBody.Type;

export const SearchProviderOptionsBody = strictStruct({ providerId: SandboxProviderId });
export type SearchProviderOptionsBody = typeof SearchProviderOptionsBody.Type;

export const SearchProviderOptionsResponse = strictStruct({
	schema: Schema.NullOr(PropertySchema),
});
export type SearchProviderOptionsResponse = typeof SearchProviderOptionsResponse.Type;

const trimmedNonEmptyString = Schema.Trim.pipe(Schema.check(Schema.isMinLength(1)));
const providerSearchResultMetadataValueSchema = Schema.Union([
	Schema.Finite,
	trimmedNonEmptyString,
	/** A length, shown the way the person's language writes durations. */
	strictStruct({ minutes: Schema.Finite }),
	Message,
]);
export const ProviderSearchResultItem = strictStruct({
	title: trimmedNonEmptyString,
	imageUrl: Schema.optional(trimmedNonEmptyString),
	/** What the item is about, in plain text, shown when a person looks closer before adding it. */
	description: Schema.optional(trimmedNonEmptyString),
	externalId: ProviderEntityReference.fields.externalId,
	metadata: Schema.optional(Schema.NonEmptyArray(providerSearchResultMetadataValueSchema)),
});
export type ProviderSearchResultItem = typeof ProviderSearchResultItem.Type;

export const SearchProviderEntitiesResponse = strictStruct({
	providerName: Message,
	items: Schema.Array(ProviderSearchResultItem),
	providerId: ProviderEntityReference.fields.providerId,
	rootEntitySchemaSlug: ProviderEntityReference.fields.entitySchemaSlug,
	details: Schema.optional(
		strictStruct({
			nextPage: Schema.NullOr(Schema.Finite),
			totalItems: Schema.optional(Schema.Finite),
		}),
	),
});
export type SearchProviderEntitiesResponse = typeof SearchProviderEntitiesResponse.Type;

const ProviderSearchFailureCause = Schema.Union([
	strictStruct({ code: Schema.Literal("missing-config"), configNames: Schema.Array(DisplayText) }),
	strictStruct({ code: Schema.Literal("provider-error") }),
]);

const ProviderEntityBadRequestReason = Schema.Union([
	strictStruct({ cause: ProviderSearchFailureCause, code: Schema.Literal("search-failed") }),
	strictStruct({ code: Schema.Literal("invalid-search-result") }),
	strictStruct({ code: Schema.Literal("invalid-search-options") }),
	strictStruct({ code: Schema.Literal("search-options-unavailable") }),
	strictStruct({ providerId: SandboxProviderId, code: Schema.Literal("search-unsupported") }),
	strictStruct({
		code: Schema.Literal("invalid-import-input"),
		field: Schema.Literals(["providerId", "externalId", "entryEventSchemaSlug"]),
	}),
	strictStruct({
		providerId: SandboxProviderId,
		code: Schema.Literal("search-options-unsupported"),
	}),
]);

const ProviderEntityNotFoundReason = Schema.Union([
	strictStruct({ jobId: Schema.String, code: Schema.Literal("import-job-not-found") }),
	strictStruct({ providerId: SandboxProviderId, code: Schema.Literal("provider-not-found") }),
	strictStruct({
		entitySchemaSlug: EntitySchemaSlug,
		code: Schema.Literal("entity-schema-not-found"),
	}),
]);

export class ProviderEntityNotFound extends Schema.TaggedError<
	ProviderEntityNotFound,
	{ readonly brand: unique symbol }
>()("ProviderEntityNotFound", { reason: ProviderEntityNotFoundReason }) {}

export class ProviderEntityBadRequest extends Schema.TaggedError<
	ProviderEntityBadRequest,
	{ readonly brand: unique symbol }
>()("ProviderEntityBadRequest", { reason: ProviderEntityBadRequestReason }) {}

export class ProviderEntityInternalError extends Schema.TaggedError<
	ProviderEntityInternalError,
	{ readonly brand: unique symbol }
>()("ProviderEntityInternalError", {
	reason: strictStruct({ code: Schema.Literal("unexpected-error") }),
}) {}

export class ProviderEntityImportBacklogFull extends Schema.TaggedError<
	ProviderEntityImportBacklogFull,
	{ readonly brand: unique symbol }
>()("ProviderEntityImportBacklogFull", {
	reason: strictStruct({
		limit: Schema.Int,
		retryAfterSeconds: Schema.Int,
		code: Schema.Literal("import-backlog-full"),
	}),
}) {}
