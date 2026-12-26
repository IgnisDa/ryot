import { integrationLots } from "@ryot-io/contract/modules/integrations/types";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { strictStruct } from "@ryot-io/contract/schema/utils";
import { Schema } from "@ryot-io/plugin-kit/effect";

import { hostResultSchema } from "../wire";
import { nonEmptyString } from "./primitives";

export const integrationLotSchema = Schema.Literals(integrationLots);
export const integrationProviderSchema = Schema.String;
export const integrationProviderSettingsSchema = Schema.Record(Schema.String, JsonValue);
export const integrationRecordSchema = strictStruct({
	id: Schema.String,
	userId: Schema.String,
	createdAt: Schema.String,
	updatedAt: Schema.String,
	lot: integrationLotSchema,
	isDisabled: Schema.Boolean,
	minimumProgress: Schema.Finite,
	maximumProgress: Schema.Finite,
	sourceKey: Schema.NonEmptyString,
	name: Schema.NullOr(Schema.String),
	provider: integrationProviderSchema,
	webhookUrl: Schema.optional(Schema.String),
	lastFinishedAt: Schema.NullOr(Schema.String),
	providerSpecifics: integrationProviderSettingsSchema,
	extraSettings: strictStruct({ disableOnContinuousErrors: Schema.Boolean }),
});
export type IntegrationRecord = Schema.Schema.Type<typeof integrationRecordSchema>;
export const listIntegrationsOptionsSchema = strictStruct({
	cursor: Schema.optional(Schema.String),
	isDisabled: Schema.optional(Schema.Boolean),
	provider: Schema.optional(integrationProviderSchema),
});
export type ListIntegrationsOptions = Schema.Schema.Type<typeof listIntegrationsOptionsSchema>;
export const getCurrentIntegrationArgsSchema = Schema.Tuple([]);
export const getOAuthAccessTokenArgsSchema = Schema.Tuple([
	strictStruct({ field: nonEmptyString }),
]);
export const oauthAccessTokenSchema = strictStruct({
	expiresAt: Schema.String,
	accessToken: Schema.String,
});
export const getOAuthAccessTokenResultSchema = hostResultSchema(oauthAccessTokenSchema);
export const invalidateOAuthAccessTokenArgsSchema = Schema.Tuple([
	strictStruct({ field: nonEmptyString, accessToken: nonEmptyString }),
]);
export const invalidateOAuthAccessTokenResultSchema = hostResultSchema(Schema.Null);
export const listIntegrationsDataSchema = strictStruct({
	items: Schema.Array(integrationRecordSchema),
	pageInfo: strictStruct({ hasMore: Schema.Boolean, nextCursor: Schema.NullOr(Schema.String) }),
});
export const getCurrentIntegrationResultSchema = hostResultSchema(integrationRecordSchema);
export const listIntegrationsResultSchema = hostResultSchema(listIntegrationsDataSchema);
export const listIntegrationsArgsSchema = Schema.Tuple([
	Schema.optionalKey(listIntegrationsOptionsSchema),
]);
