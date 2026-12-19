import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { parseVersion } from "@ryot-io/contract/modules/system/version";
import { compareStable } from "@ryot-io/release-notes/version";
import { Context, Effect, Layer } from "effect";

import { AuthService } from "#modules/accounts/auth/service";

import { ReleaseNotesCatalog } from "./catalog";

export class ReleaseNotesService extends Context.Service<ReleaseNotesService>()(
	"@ryot-io/kernel-backend/modules/accounts/release-notes/service/ReleaseNotesService",
	{
		make: Effect.gen(function* () {
			const auth = yield* AuthService;
			const catalog = yield* ReleaseNotesCatalog;

			const list = Effect.succeed({ releases: catalog });

			const unseen = Effect.fn("ReleaseNotesService.unseen")(function* (user: CurrentUserValue) {
				const { createdAt, seenVersion } = yield* auth.releaseNotesState(user.id);
				const seen = seenVersion === null ? undefined : parseVersion(seenVersion);
				const joined = createdAt.toISOString().slice(0, 10);
				const releases = catalog.filter((release) => {
					const version = parseVersion(release.version);
					if (version === undefined) {
						return false;
					}
					return seen === undefined ? release.date > joined : compareStable(version, seen) > 0;
				});
				return { releases };
			});

			const markSeen = Effect.fn("ReleaseNotesService.markSeen")(function* (
				user: CurrentUserValue,
				version: string,
			) {
				const next = parseVersion(version);
				if (next === undefined || !catalog.some((release) => release.version === version)) {
					return;
				}
				const { seenVersion } = yield* auth.releaseNotesState(user.id);
				const seen = seenVersion === null ? undefined : parseVersion(seenVersion);
				if (seen === undefined || compareStable(next, seen) > 0) {
					yield* auth.setReleaseNotesSeenVersion(user.id, version);
				}
			});

			return { list, unseen, markSeen };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
