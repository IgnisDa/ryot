import { Schema } from "effect";

import {
	type ProviderOperation,
	ProviderOperationPayload,
} from "#modules/entities/enrichment/provider-operation";
import { makeEnrichmentJobKind } from "#modules/entities/enrichment/request-job";

export const EntityTranslationJob = makeEnrichmentJobKind("entity-translation");

export const translationOperation = {
	name: "translation",
	label: "Translation",
	job: EntityTranslationJob,
	inputs: "translationInputs",
	generation: "contentGeneration",
	script: "resolveUserTranslateScript",
} satisfies ProviderOperation;

export const TranslationRequestPayload = Schema.Struct({
	...ProviderOperationPayload.fields,
	language: Schema.String,
});

export type TranslationRequestPayload = typeof TranslationRequestPayload.Type;
