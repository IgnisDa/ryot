import { asc, eq, getTableColumns } from "drizzle-orm";
import { Effect } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";

/** The executions pinned to a script, of `pluginId` when given. */
export const listWorkflowReferences = (pluginId?: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({
					...getTableColumns(schema.sandboxWorkflowReference),
					pluginId: schema.pluginRevision.pluginId,
					contentHash: schema.sandboxScript.contentHash,
				})
				.from(schema.sandboxWorkflowReference)
				.innerJoin(
					schema.sandboxScript,
					eq(schema.sandboxScript.id, schema.sandboxWorkflowReference.scriptId),
				)
				.innerJoin(
					schema.pluginRevision,
					eq(schema.pluginRevision.id, schema.sandboxScript.pluginRevisionId),
				)
				.where(pluginId === undefined ? undefined : eq(schema.pluginRevision.pluginId, pluginId))
				.orderBy(asc(schema.sandboxWorkflowReference.executionId)),
		),
	);
