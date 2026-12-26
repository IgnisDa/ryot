import { expect } from "bun:test";

import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { parseRegistryImportSourceInput } from "@ryot-io/kernel-backend/modules/imports/runtime/source-metadata";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { mediaImportSources } from "../backend/imports/sources";

const uploadToken = "upload-1";

const admit = Effect.fn(function* (slug: string, properties: Record<string, JsonValue>) {
	const source = mediaImportSources.find((candidate) => candidate.slug === slug);
	if (!source) {
		return yield* Effect.die(`Missing media import source: ${slug}`);
	}
	return yield* parseRegistryImportSourceInput(source, {
		...properties,
		source: { slug, owner: definitionOwner("media-owner") },
	});
});

it.effect.each<Record<string, JsonValue>>([
	{ mode: "export", exportUploadToken: uploadToken },
	{ mode: "user", username: "alice" },
	{ mode: "list", collection: "Favorites", url: "https://trakt.tv/users/alice/lists/favorites" },
] as const)(
	"admits Trakt $mode input",
	(properties) =>
		Effect.gen(function* () {
			expect(yield* admit("trakt", properties)).toEqual(properties);
		}),
	testTimeout,
);

it.effect.each([
	["mode", {}],
	["username", { username: "alice" }],
	["mode", { mode: "unknown" }],
	["mode", { mode: null }],
	["username", { mode: "user" }],
	["username", { mode: "user", username: null }],
	[
		"collection",
		{
			mode: "user",
			username: "alice",
			collection: "Favorites",
			url: "https://trakt.tv/users/alice/lists/favorites",
		},
	],
	["exportUploadToken", { mode: "export" }],
	["exportUploadToken", { mode: "export", exportUploadToken: null }],
	["username", { mode: "export", username: "alice", exportUploadToken: uploadToken }],
	["exportUploadToken", { mode: "user", username: "alice", exportUploadToken: uploadToken }],
	["collection", { mode: "list", url: "https://trakt.tv/users/alice/lists/favorites" }],
	[
		"username",
		{
			mode: "list",
			username: "alice",
			collection: "Favorites",
			url: "https://trakt.tv/users/alice/lists/favorites",
		},
	],
	["url", { mode: "list", url: "not-a-url", collection: "Favorites" }],
] as const)(
	"rejects invalid Trakt input %j %#",
	([field, properties]) =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(admit("trakt", properties));
			expect(error).toContain("Import source input is invalid:");
			expect(error).toContain(field);
		}),
	testTimeout,
);

it.effect.each<Record<string, JsonValue>>([
	{ animeUploadToken: uploadToken },
	{ mangaUploadToken: uploadToken },
	{ animeUploadToken: uploadToken, mangaUploadToken: uploadToken },
	{ mangaUploadToken: null, animeUploadToken: uploadToken },
	{ animeUploadToken: null, mangaUploadToken: uploadToken },
] as const)(
	"admits MyAnimeList export alternatives %#",
	(properties) =>
		Effect.gen(function* () {
			expect(yield* admit("myanimelist", properties)).toEqual(properties);
		}),
	testTimeout,
);

it.effect.each<Record<string, JsonValue>>([
	{},
	{ animeUploadToken: null, mangaUploadToken: null },
	{ animeUploadToken: "" },
	{ mangaUploadToken: "" },
] as const)(
	"rejects MyAnimeList input without a usable export %#",
	(properties) =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(admit("myanimelist", properties));
			expect(error).toContain("Import source input is invalid:");
			expect(error).toContain("UploadToken");
		}),
	testTimeout,
);

it.effect.each<Record<string, JsonValue>>([
	{},
	{ timezone: null },
	{ timezone: "" },
	{ timezone: "not-a-timezone" },
])(
	"rejects missing or invalid AniList timezone %#",
	(properties) =>
		Effect.gen(function* () {
			const error = yield* Effect.flip(admit("anilist", { uploadToken, ...properties }));
			expect(error).toContain("Import source input is invalid:");
			expect(error).toContain("timezone");
		}),
	testTimeout,
);
