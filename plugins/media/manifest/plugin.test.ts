import { expect } from "bun:test";

import { BunFileSystem } from "@effect/platform-bun";
import { httpOriginAllows } from "@ryot-io/contract/modules/plugins/http-origins";
import { pluginNetworkAccess } from "@ryot-io/contract/modules/plugins/manifest";
import { assert } from "@ryot-io/testing/assert";
import { arrayContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem } from "effect";

import { consumptionRollup } from "../shared/consumption-rollup";
import { isMediaChildEntitySchemaSlug, mediaEntityEditors } from "../shared/media-entity-editors";
import {
	mediaFoldEventSchemaSlugs,
	mediaLibraryMemberEntitySchemaSlugs,
} from "../shared/media-schema-slugs";
import { declaredManifest } from "../tests/declared-manifest";
import { mediaPlugin } from "./plugin";

layer(BunFileSystem.layer)((test) => {
	test.effect(
		"declares descriptive metadata for each discovered provider",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const entries = yield* fs.glob("backend/providers/**/*.sandbox.ts", {
					root: process.cwd(),
				});
				const filesByProvider = new Map<string, string[]>();
				for (const entry of entries) {
					const segments = entry.slice("backend/providers/".length).split("/");
					const file = segments.at(-1);
					assert(file && segments.length > 1);
					const providerSlug = segments.slice(0, -1).join(".");
					filesByProvider.set(providerSlug, [
						...(filesByProvider.get(providerSlug) ?? []),
						file.replace(".sandbox.ts", ""),
					]);
				}

				expect(sortBy([...filesByProvider.keys()])).toEqual(
					sortBy(declaredManifest.providers.map(({ slug }) => slug)),
				);
				const associatedScripts: string[] = [];
				for (const provider of declaredManifest.providers) {
					const files = filesByProvider.get(provider.slug) ?? [];
					expect(files).toContain("provider");
					associatedScripts.push(
						...files
							.filter((file) => file !== "provider")
							.map((file) => `${provider.slug}.${file}`),
					);
				}
				expect(sortBy(associatedScripts)).toEqual([
					"movie.tmdb.trending",
					"music.youtube-music.history",
					"show.tmdb.trending",
				]);
			}),
		testTimeout,
	);
});

it("protects the Media Library from clear and merge operations", () => {
	expect(mediaPlugin.entitySchemas.find(({ slug }) => slug === "media-library")).toMatchObject({
		userState: { deniedOperations: ["clear", "merge"] },
	});
});

it("permits Cover Art Archive redirect hops without applying the MusicBrainz limit", () => {
	for (const origin of [
		"https://coverartarchive.org",
		"https://archive.org",
		"https://ia800505.us.archive.org",
	]) {
		expect(mediaPlugin.httpOrigins.some((declared) => httpOriginAllows(declared, origin))).toBe(
			true,
		);
		expect(
			mediaPlugin.httpRateLimits.some(({ origins }) =>
				origins.some((declared) => httpOriginAllows(declared, origin)),
			),
		).toBe(false);
	}
});

it("keeps provider secrets private and limits outbound server URLs to declared settings", () => {
	expect(mediaPlugin.configSchema.fields.tmdbAccessToken?.secret).toBe(true);
	expect(mediaPlugin.configSchema.fields.anilistClientSecret?.secret).toBe(true);
	expect(pluginNetworkAccess({ ...declaredManifest, scripts: [] }).serverUrlFields).toMatchObject({
		config: ["tmdbUrl"],
		importSources: { plex: ["apiUrl"] },
		integrationProviders: { radarr: ["baseUrl"] },
	});
});

it("declares library membership for member creates, imports, events, and collection adds", () => {
	expect(mediaPlugin.memberships).toEqual([
		{
			slug: "media-library",
			silentEventProperty: "completionSilent",
			targetEntitySchemaSlug: "media-library",
			relationshipSchemaSlug: "in-media-library",
			recordEventSchemaSlug: "add-to-media-library",
			memberEntitySchemaSlugs: [...mediaLibraryMemberEntitySchemaSlugs],
			join: {
				events: true,
				providerImport: true,
				kernelCollectionAdd: true,
				entityCreate: mediaLibraryMemberEntitySchemaSlugs.filter(
					(slug) => !isMediaChildEntitySchemaSlug(slug),
				),
			},
		},
	]);
	expect(
		declaredManifest.hooks.filter(({ scriptSlug }) => scriptSlug.includes("library-membership")),
	).toEqual([]);
});

it("reacts to kernel collection data only in user-scoped after hooks", () => {
	const observers = declaredManifest.hooks.flatMap((hook) =>
		hook.targets.flatMap((target) =>
			target.owner.kind !== "self"
				? [
						{
							target,
							slug: hook.slug,
							stage: hook.stage,
							executionScope: "executionScope" in hook ? hook.executionScope : null,
						},
					]
				: [],
		),
	);
	const membershipTarget = {
		resource: "event",
		operation: "create",
		owner: { kind: "kernel" },
		entitySchemaSlug: "collection",
		eventSchemaSlug: "add-entity-to-collection",
	};
	expect(observers).toEqual<unknown>([
		{ stage: "after", executionScope: "user", target: membershipTarget, slug: "media.radarr-push" },
		{
			stage: "after",
			executionScope: "user",
			slug: "media.review-created",
			target: { ...membershipTarget, eventSchemaSlug: "review" },
		},
		{ stage: "after", executionScope: "user", target: membershipTarget, slug: "media.sonarr-push" },
	]);
});

const owner = { kind: "self" };
const historyFold = (
	entitySchemaSlug: string,
	...entityProperties: ReadonlyArray<{
		readonly entitySchemaSlug: string;
		readonly properties: ReadonlyArray<string>;
	}>
) => ({
	rollups: [consumptionRollup],
	scriptSlug: "fold.media-history",
	subject: { owner, entitySchemaSlug },
	events: mediaFoldEventSchemaSlugs.map((eventSchemaSlug) => ({ owner, eventSchemaSlug })),
	entityProperties: entityProperties.map((read) => ({
		owner,
		properties: read.properties,
		entitySchemaSlug: read.entitySchemaSlug,
	})),
});
const episodeReads = (entitySchemaSlug: string) => ({
	entitySchemaSlug,
	properties: ["airingAt", "episodeNumber", "publishDate"],
});
const titleReads = (entitySchemaSlug: string, ...status: ReadonlyArray<string>) => ({
	entitySchemaSlug,
	properties: [...status, "publishDate", "publishYear"],
});

it("folds media history on every library member schema, replaying on what the fold reads and rolling up consumption", () => {
	const folds = new Map(
		declaredManifest.folds.map((fold) => [fold.subject.entitySchemaSlug, fold] as const),
	);
	expect([...folds.keys()].sort()).toEqual([...mediaLibraryMemberEntitySchemaSlugs].sort());
	expect(folds.get("show")).toEqual<unknown>(
		historyFold("show", titleReads("show", "productionStatus"), episodeReads("show-episode")),
	);
	expect(folds.get("podcast")).toEqual<unknown>(
		historyFold(
			"podcast",
			titleReads("podcast", "productionStatus"),
			episodeReads("podcast-episode"),
		),
	);
	expect(folds.get("book")).toEqual<unknown>(historyFold("book", titleReads("book")));
	expect(folds.get("show-episode")).toEqual<unknown>(
		historyFold("show-episode", { properties: ["publishDate"], entitySchemaSlug: "show-episode" }),
	);
	expect(folds.get("person")).toEqual<unknown>(historyFold("person"));
});

it("replays each library member on every release property its schema declares", () => {
	const fields = new Map(
		mediaPlugin.entitySchemas.map(({ slug, propertiesSchema }) => [
			slug,
			Object.keys(propertiesSchema.fields),
		]),
	);
	for (const { subject, entityProperties } of declaredManifest.folds) {
		for (const { properties, entitySchemaSlug } of entityProperties) {
			expect(fields.get(entitySchemaSlug)).toEqual<unknown>(arrayContaining([...properties]));
		}
		const own = entityProperties.find(
			({ entitySchemaSlug }) => entitySchemaSlug === subject.entitySchemaSlug,
		);
		const releases = ["publishDate", "publishYear"].filter((property) =>
			fields.get(subject.entitySchemaSlug)?.includes(property),
		);
		expect(own?.properties ?? [], subject.entitySchemaSlug).toEqual<unknown>(
			arrayContaining(releases),
		);
	}
});

it("does not automatically retry external pushes or notifications", () => {
	const hooks = declaredManifest.hooks.filter(({ slug }) =>
		[
			"media.radarr-push",
			"media.sonarr-push",
			"media.notification",
			"media.jellyfin-push",
		].includes(slug),
	);
	expect(hooks).toHaveLength(4);
	for (const hook of hooks) {
		expect(hook).toMatchObject({
			stage: "after",
			retry: { maxAttempts: 1, externalIdempotency: "none" },
		});
	}
});

it("edits credits from media, membership from groups, and children under a fixed parent", () => {
	const editors = Object.fromEntries(
		mediaPlugin.entitySchemas.flatMap(({ slug, editor }) => (editor ? [[slug, editor]] : [])),
	);
	expect(editors).toEqual(mediaEntityEditors);
	expect(editors["person"]).toEqual({ relationships: [] });
	expect(editors["company"]).toEqual({ relationships: [] });
	expect(editors["movie"]?.relationships).toEqual([
		{ direction: "outgoing", slug: "movie-to-genre" },
		{ direction: "incoming", slug: "person-to-movie" },
		{ direction: "incoming", slug: "company-to-movie" },
	]);
	expect(editors["music-group"]?.relationships).toEqual([
		{ direction: "outgoing", slug: "music-group-to-music" },
		{ direction: "incoming", slug: "person-to-music-group" },
		{ direction: "incoming", slug: "company-to-music-group" },
	]);
	expect(editors["movie-group"]?.relationships).toEqual([
		{ direction: "outgoing", slug: "movie-group-to-movie" },
	]);
	for (const [slug, relationshipSlug] of [
		["show-season", "show-to-show-season"],
		["show-episode", "show-season-to-show-episode"],
		["podcast-episode", "podcast-to-podcast-episode"],
	] as const) {
		expect(editors[slug]).toEqual({
			deletable: true,
			relationships: [{ direction: "parent", slug: relationshipSlug }],
		});
		expect(
			mediaPlugin.relationshipSchemas.find((schema) => schema.slug === relationshipSlug)
				?.userWritePolicy,
		).toBe("source-owner");
	}
});
