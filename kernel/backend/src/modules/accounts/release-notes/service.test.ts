import { expect } from "bun:test";

import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import type { PublishedRelease } from "@ryot-io/contract/modules/release-notes/schemas";
import { UserId } from "@ryot-io/contract/schema/brands";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { partialFake } from "@ryot-io/testing/fakes";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref } from "effect";

import { AuthService } from "#modules/accounts/auth/service";

import { ReleaseNotesCatalog } from "./catalog";
import { ReleaseNotesService } from "./service";

const user: CurrentUserValue = {
	image: null,
	name: "Test User",
	email: "user@example.com",
	id: UserId.make("user-id"),
	preferences: defaultUserPreferences,
};

const release = (version: string, date: string): PublishedRelease => ({
	date,
	version,
	intro: "",
	sections: [{ section: "fix", entries: [`${version} fix.`] }],
});

const catalog = [
	release("11.1.0", "2027-02-01"),
	release("11.0.1", "2027-01-10"),
	release("11.0.0", "2026-12-20"),
];

class SeenVersion extends Context.Service<SeenVersion, Ref.Ref<null | string>>()(
	"@ryot-io/kernel-backend/modules/accounts/release-notes/service.test/SeenVersion",
) {}

const serviceLayer = (state: { readonly createdAt: string; readonly seenVersion: null | string }) =>
	ReleaseNotesService.layer.pipe(
		Layer.provideMerge(
			Layer.effectContext(
				Effect.gen(function* () {
					const seen = yield* Ref.make(state.seenVersion);
					return Context.make(
						AuthService,
						partialFake<AuthService["Service"]>({
							setReleaseNotesSeenVersion: (_userId: UserId, version: string) =>
								Ref.set(seen, version),
							releaseNotesState: () =>
								Effect.map(Ref.get(seen), (seenVersion) => ({
									seenVersion,
									createdAt: new Date(state.createdAt),
								})),
						}),
					).pipe(Context.add(ReleaseNotesCatalog, catalog), Context.add(SeenVersion, seen));
				}),
			),
		),
	);

const unseenVersions = Effect.gen(function* () {
	const service = yield* ReleaseNotesService;
	const { releases } = yield* service.unseen(user);
	return releases.map(({ version }) => version);
});

layer(serviceLayer({ seenVersion: null, createdAt: "2027-01-10T10:00:00Z" }))((test) => {
	test.effect(
		"shows an account that never dismissed the notes only releases made after the day it was created",
		() =>
			Effect.gen(function* () {
				expect(yield* unseenVersions).toEqual(["11.1.0"]);
			}),
		testTimeout,
	);
});

layer(serviceLayer({ seenVersion: "11.0.0", createdAt: "2024-01-01T00:00:00Z" }))((test) => {
	test.effect(
		"shows releases newer than the last one the user saw",
		() =>
			Effect.gen(function* () {
				expect(yield* unseenVersions).toEqual(["11.1.0", "11.0.1"]);
				const service = yield* ReleaseNotesService;
				yield* service.markSeen(user, "11.1.0");
				expect(yield* unseenVersions).toEqual([]);
			}),
		testTimeout,
	);
});

layer(serviceLayer({ seenVersion: "11.0.1", createdAt: "2024-01-01T00:00:00Z" }))((test) => {
	test.effect(
		"never moves the seen release backwards or to a release it does not know",
		() =>
			Effect.gen(function* () {
				const service = yield* ReleaseNotesService;
				const seen = yield* SeenVersion;
				yield* service.markSeen(user, "11.0.0");
				yield* service.markSeen(user, "12.0.0");
				yield* service.markSeen(user, "not-a-version");
				expect(yield* Ref.get(seen)).toBe("11.0.1");
			}),
		testTimeout,
	);
});
