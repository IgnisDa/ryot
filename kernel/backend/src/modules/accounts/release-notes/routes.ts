import { AuthorizationContext, CurrentUser } from "@ryot-io/contract/auth-middleware";
import { AppContract } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ReleaseNotesService } from "./service";

export const ReleaseNotesRoutesLive = HttpApiBuilder.group(
	AppContract,
	"releaseNotes",
	(handlers) =>
		handlers
			.handle("list", () =>
				Effect.gen(function* () {
					const service = yield* ReleaseNotesService;
					return yield* service.list;
				}),
			)
			.handle("unseen", () =>
				Effect.gen(function* () {
					const user = yield* CurrentUser;
					const service = yield* ReleaseNotesService;
					return yield* service.unseen(user).pipe(dieOnDbError);
				}),
			)
			.handle("markSeen", ({ payload }) =>
				Effect.gen(function* () {
					const authorization = yield* AuthorizationContext;
					if (authorization.impersonation !== undefined) {
						return;
					}
					const user = yield* CurrentUser;
					const service = yield* ReleaseNotesService;
					yield* service.markSeen(user, payload.version).pipe(dieOnDbError);
				}),
			),
);
