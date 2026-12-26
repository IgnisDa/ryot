import type { EnrichmentOperation } from "@ryot-io/contract/modules/entities/schemas";
import { sql, type SQLWrapper } from "drizzle-orm";

import { entityEnrichmentRequest as request } from "#schema/tables/enrichment";

/** The entity columns that identify which enrichment requests describe it. */
type EnrichmentSubject = {
	readonly id: SQLWrapper;
	readonly userId: SQLWrapper;
	readonly providerId: SQLWrapper;
	readonly externalId: SQLWrapper;
	readonly assetGeneration: SQLWrapper;
	readonly entitySchemaSlug: SQLWrapper;
	readonly contentGeneration: SQLWrapper;
	readonly entitySchemaPluginId: SQLWrapper;
};

/**
 * Whether a request is one requester's enrichment work on an entity: attached to it, or admitted for its
 * provider identity before a root write could attach it, as imports and plugin workflows are. Status and
 * retry both read the latest such request, so a retry finds the failure a page shows.
 */
export const applicableEnrichmentRequest = (
	subject: EnrichmentSubject,
	input: {
		readonly level?: "base" | "full";
		readonly requester: null | string;
		readonly language?: null | string;
		readonly operation: EnrichmentOperation;
	},
) => sql`(
	(${request.entityId} = ${subject.id} or (
		${request.entityId} is null
		and ${request.providerId} = ${subject.providerId}
		and ${request.externalId} = ${subject.externalId}
		and ${request.entitySchemaSlug} = ${subject.entitySchemaSlug}
		and ${request.pluginId} = ${subject.entitySchemaPluginId}
		and ${request.scopeUserId} is not distinct from ${subject.userId}
	))
	and ${request.operation} = ${input.operation}
	and ${request.requesterUserId} is not distinct from ${input.requester}
	${input.level === undefined ? sql`` : sql`and ${request.level} = ${input.level}`}
	${
		input.operation === "translation"
			? sql`and ${request.language} = ${input.language ?? null} and ${request.sourceGeneration} = ${subject.contentGeneration}`
			: sql``
	}
	${input.operation === "assets" ? sql`and ${request.sourceGeneration} = ${subject.assetGeneration}` : sql``}
)`;
