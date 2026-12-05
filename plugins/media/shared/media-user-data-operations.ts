import { Schema } from "@ryot-app/plugin-kit/effect";
import { SubmissionEnvelope } from "@ryot-app/plugin-kit/schema";

import { mediaLibraryMemberEntitySchemaSlugs } from "./media-schema-slugs";

const MediaLibraryMemberEntitySchemaSlug = Schema.Literals(mediaLibraryMemberEntitySchemaSlugs);

export const MediaUserDataInput = Schema.Union([
	Schema.Struct({
		...SubmissionEnvelope.fields,
		entityId: Schema.NonEmptyString,
		action: Schema.Literal("remove"),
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

export type MediaUserDataInput = typeof MediaUserDataInput.Type;

export type MediaUserDataAction =
	| Omit<
			Extract<MediaUserDataInput, { readonly action: "merge" }>,
			keyof typeof SubmissionEnvelope.fields
	  >
	| Omit<
			Extract<MediaUserDataInput, { readonly action: "remove" }>,
			keyof typeof SubmissionEnvelope.fields
	  >;

export const MediaUserDataOutput = Schema.Struct({});

export type MediaUserDataOutput = typeof MediaUserDataOutput.Type;
