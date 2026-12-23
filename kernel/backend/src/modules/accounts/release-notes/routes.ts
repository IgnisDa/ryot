import { AuthorizationContext, CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { ReleaseNotesCatalog } from "./catalog";
import { makeReleaseNotesService } from "./service";

export const ReleaseNotesRoutesLive = HttpApiBuilder.group(
	RyotHttpApi,
	"releaseNotes",
	(handlers) =>
		Effect.map(makeReleaseNotesService, (notes) =>
			handlers
				.handle("list", () => notes.list)
				.handle("unseen", () =>
					Effect.gen(function* () {
						const user = yield* CurrentUser;
						return yield* notes.unseen(user).pipe(dieOnDbError);
					}),
				)
				.handle("markSeen", ({ payload }) =>
					Effect.gen(function* () {
						const authorization = yield* AuthorizationContext;
						if (authorization.impersonation !== undefined) {
							return;
						}
						const user = yield* CurrentUser;
						yield* notes.markSeen(user, payload.version).pipe(dieOnDbError);
					}),
				),
		),
).pipe(Layer.provide(ReleaseNotesCatalog.layer));
