import { AuthoredPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import type { PropertyValidationError } from "@ryot-io/contract/schema/property-schema";
import { validatePropertySchemaDefinition } from "@ryot-io/contract/schema/property-schema-definition";
import {
	parseErrorToIssues,
	toValidationError,
} from "@ryot-io/contract/schema/property-validation";
import { Effect, Result, Schema } from "effect";

export const parsePropertySchemaInput = (
	input: unknown,
): Effect.Effect<AuthoredPropertySchema, PropertyValidationError> => {
	const decoded = Schema.decodeUnknownResult(Schema.toType(AuthoredPropertySchema))(input);
	if (Result.isFailure(decoded)) {
		return Effect.fail(toValidationError(parseErrorToIssues(decoded.failure)));
	}
	const issues = validatePropertySchemaDefinition(decoded.success);
	return issues.length > 0
		? Effect.fail(toValidationError(issues))
		: Effect.succeed(decoded.success);
};
