import { Schema } from "@ryot-io/plugin-kit/effect";
import { SubmissionEnvelope } from "@ryot-io/plugin-kit/schema";

import { mediaLibraryMemberEntitySchemaSlugs } from "./media-schema-slugs";

const MediaLibraryMemberEntitySchemaSlug = Schema.Literals(mediaLibraryMemberEntitySchemaSlugs);

export const MediaUserDataInput = Schema.Union([
	Schema.Struct({
		...SubmissionEnvelope.fields,
		entityId: Schema.NonEmptyString,
		action: Schema.Literal("remove"),
		entitySchemaSlug: MediaLibraryMemberEntitySchemaSlug,
	}),
	/** Deletes a title its owner created, with its seasons, episodes and everyone's data on them. */
	Schema.Struct({
		...SubmissionEnvelope.fields,
		entityId: Schema.NonEmptyString,
		action: Schema.Literal("delete"),
		entitySchemaSlug: MediaLibraryMemberEntitySchemaSlug,
	}),
	Schema.Struct({
		...SubmissionEnvelope.fields,
		action: Schema.Literal("merge"),
		mergeFrom: Schema.NonEmptyString,
		mergeInto: Schema.NonEmptyString,
		entitySchemaSlug: MediaLibraryMemberEntitySchemaSlug,
	}),
]);

export type MediaUserDataAction =
	| Omit<
			Extract<MediaUserDataInput, { readonly action: "merge" }>,
			keyof typeof SubmissionEnvelope.fields
	  >
	| Omit<
			Extract<MediaUserDataInput, { readonly action: "remove" | "delete" }>,
			keyof typeof SubmissionEnvelope.fields
	  >;

type MediaUserDataInput = typeof MediaUserDataInput.Type;

export const MediaUserDataOutput = Schema.Struct({});

export type MediaUserDataOutput = typeof MediaUserDataOutput.Type;
