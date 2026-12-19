import { AuthoredPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import {
	createPropertySchemaMessage,
	type PropertyValidationError,
} from "@ryot-io/contract/schema/property-schema";
import { validatePropertySchemaDefinition } from "@ryot-io/contract/schema/property-schema-definition";
import {
	parseErrorToIssues,
	toValidationError,
} from "@ryot-io/contract/schema/property-validation";
import { Effect, Result, Schema } from "effect";

const decodePropertySchemaEither = (input: unknown, emptyFieldsMessage?: string) => {
	const decoded = Schema.decodeUnknownResult(Schema.toType(AuthoredPropertySchema))(input);
	if (Result.isFailure(decoded)) {
		return Result.fail(toValidationError(parseErrorToIssues(decoded.failure)));
	}
	const propertySchema = decoded.success;
	if (emptyFieldsMessage && Object.keys(propertySchema.fields).length === 0) {
		return Result.fail(toValidationError([{ path: [], message: emptyFieldsMessage }]));
	}
	const issues = validatePropertySchemaDefinition(propertySchema);
	return issues.length > 0
		? Result.fail(toValidationError(issues))
		: Result.succeed(propertySchema);
};

const parsePropertySchemaInput = (
	input: unknown,
	labels: { propertiesLabel: string },
): Effect.Effect<AuthoredPropertySchema, PropertyValidationError> => {
	const decoded = decodePropertySchemaEither(
		input,
		createPropertySchemaMessage(labels.propertiesLabel),
	);
	return Effect.fromResult(decoded);
};

export const parseLabeledPropertySchemaInput = (input: unknown, propertiesLabel: string) =>
	parsePropertySchemaInput(input, { propertiesLabel });
