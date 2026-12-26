import { Message } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { IsoUtcString, strictStruct } from "../../schema/utils";

export const SetupChangeRef = strictStruct({
	applicationId: Schema.NonEmptyString,
	revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type SetupChangeRef = typeof SetupChangeRef.Type;
export const SetupChange = strictStruct({ ...SetupChangeRef.fields, description: Message });
export type SetupChange = typeof SetupChange.Type;
export const RevertSetupChange = strictStruct({
	...SetupChangeRef.fields,
	submittedAt: IsoUtcString,
	idempotencyKey: Schema.NonEmptyString.check(Schema.isMaxLength(96)),
});
export type RevertSetupChange = typeof RevertSetupChange.Type;
