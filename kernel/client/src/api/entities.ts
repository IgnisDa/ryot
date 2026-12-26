import { AuthRateLimited } from "@ryot-io/contract/auth-middleware";
import { EntityEditorRefused } from "@ryot-io/contract/modules/entities/editor";
import {
	EntityBadRequest,
	EntityEnrichmentRefused,
	EntityNotFound,
} from "@ryot-io/contract/modules/entities/schemas";
import {
	RelationshipBadRequest,
	RelationshipNotFound,
} from "@ryot-io/contract/modules/relationships/schemas";
import { AuthUnauthorized } from "@ryot-io/instance-contract/admin-auth";
import { Schema } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";

const isDeclaredFailure = Schema.is(
	Schema.Union([
		AuthRateLimited,
		AuthUnauthorized,
		EntityBadRequest,
		EntityNotFound,
		EntityEditorRefused,
		RelationshipBadRequest,
		RelationshipNotFound,
	]),
);

export const isDeclaredEntitySaveFailure = (error: unknown) =>
	error instanceof AuthenticatedApiError && isDeclaredFailure(error.cause);

const isDeclaredRetryFailure = Schema.is(
	Schema.Union([AuthRateLimited, AuthUnauthorized, EntityNotFound, EntityEnrichmentRefused]),
);

export const isDeclaredEnrichmentFailure = (error: unknown) =>
	error instanceof AuthenticatedApiError && isDeclaredRetryFailure(error.cause);
