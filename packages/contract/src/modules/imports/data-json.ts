import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Schema } from "effect";

import type { PropertySchema } from "../../schema/property-schema";
import { strictStruct } from "../../schema/utils";
import {
	DataDocumentEntityRecord,
	DataDocumentEventRecord,
	DataDocumentRelationshipRecord,
} from "../data-records/records";
import { type DeclarationReference, KernelDefinitionOwner } from "../plugins/references";

export const dataJsonSource = "data-json";
export const dataJsonSourceReference: DeclarationReference = {
	slug: dataJsonSource,
	owner: { kind: "kernel" },
};

export const DataJsonDocument = strictStruct({
	events: Schema.Array(DataDocumentEventRecord),
	entities: Schema.Array(DataDocumentEntityRecord),
	relationships: Schema.Array(DataDocumentRelationshipRecord),
});

export type DataJsonDocument = typeof DataJsonDocument.Type;

export const DataJsonImportBody = strictStruct({
	uploadToken: Schema.NonEmptyString,
	submissionKey: Schema.optional(Schema.NonEmptyString),
	source: strictStruct({ owner: KernelDefinitionOwner, slug: Schema.Literal(dataJsonSource) }),
});

export const dataJsonImportInputSchema: PropertySchema = {
	unknownKeys: "strict",
	fields: {
		submissionKey: {
			type: "string",
			label: kernelMessage("definition.property.data-json-submission-key"),
			hint: kernelMessage("definition.property.data-json-submission-key-hint"),
			description: "Optional key to reuse the same run when retrying this submission.",
		},
		uploadToken: {
			type: "string",
			validation: { required: true },
			description: "A Ryot data document using existing schemas.",
			format: { kind: "upload", allowedFileExtensions: ["json"] },
			label: kernelMessage("definition.property.data-json-upload"),
			hint: kernelMessage("definition.property.data-json-upload-hint"),
		},
	},
};

export const dataJsonIntegrationSettingsSchema: PropertySchema = {
	fields: {},
	unknownKeys: "strict",
};
