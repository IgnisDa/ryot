import { CurrentUser } from "@ryot-io/contract/auth-middleware";
import { AppContract } from "@ryot-io/contract/contract";
import { DbError, dieOnDbError } from "@ryot-io/contract/errors";
import { PolicyFailure } from "@ryot-io/contract/modules/changes/policies";
import {
	RelationshipBadRequest,
	RelationshipNotFound,
} from "@ryot-io/contract/modules/relationships/schemas";
import { Effect, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { apiLifecycleCommand } from "#modules/automations/lifecycle/api-command";
import { kernelWriter } from "#modules/changes/changes";
import type { CommitConflict } from "#modules/changes/conflict";
import { ChangeSets } from "#modules/changes/service";

const isRouteFailure = Schema.is(
	Schema.Union([DbError, PolicyFailure, RelationshipBadRequest, RelationshipNotFound]),
);

const relationshipConflict = ({
	reason,
}: CommitConflict): Effect.Effect<never, RelationshipNotFound | RelationshipBadRequest> =>
	reason.code === "entity-not-found"
		? Effect.fail(new RelationshipNotFound({ reason }))
		: Effect.fail(
				new RelationshipBadRequest({ reason: { code: "concurrent-relationship-change" } }),
			);

export const RelationshipsRoutesLive = HttpApiBuilder.group(
	AppContract,
	"relationships",
	(handlers) =>
		handlers.handle("create", ({ payload }) =>
			Effect.gen(function* () {
				const user = yield* CurrentUser;
				const command = yield* apiLifecycleCommand(user, "relationship");
				const { slug, owner } = payload.relationshipSchema;
				if (owner.kind === "kernel") {
					return yield* new RelationshipBadRequest({ reason: { code: "kernel-owned-schema" } });
				}
				const result = yield* (yield* ChangeSets).commit(
					{
						relationships: {
							upserts: [
								{
									propertiesMode: "replace",
									itemIdentity: "relationship",
									relationshipSchemaSlug: slug,
									properties: payload.properties ?? {},
									...(payload.key === undefined ? {} : { key: payload.key }),
									source: { kind: "existing", entityId: payload.sourceEntityId },
									target: { kind: "existing", entityId: payload.targetEntityId },
								},
							],
						},
					},
					command,
					{ writer: kernelWriter(user.id, owner) },
				);
				return { relationship: result.relationships[0]?.relationship ?? null };
			}).pipe(
				Effect.catchTag("CommitConflict", relationshipConflict),
				Effect.catchIf((error) => !isRouteFailure(error), Effect.die),
				dieOnDbError,
			),
		),
);
