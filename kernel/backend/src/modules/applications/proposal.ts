import { ApplicationSelection } from "@ryot-io/contract/modules/applications/schemas";
import { IsoUtcString, strictStruct } from "@ryot-io/contract/schema/utils";
import { Schema } from "effect";

export const PreviewSelection = strictStruct({
	undo: Schema.Boolean,
	selection: ApplicationSelection,
});
export const SelectionProposal = strictStruct({
	...PreviewSelection.fields,
	submittedAt: IsoUtcString,
	fingerprint: Schema.String,
	expectedRevision: Schema.Int,
	after: Schema.Array(Schema.String),
	added: Schema.Array(Schema.String),
	before: Schema.Array(Schema.String),
	removed: Schema.Array(Schema.String),
});
export type SelectionProposal = typeof SelectionProposal.Type;
