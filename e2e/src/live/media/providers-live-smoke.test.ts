import type { SandboxProviderId } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import {
	countEntityTranslations,
	createAuthenticatedClient,
	enqueueProviderEntityImport,
	getEntity,
	openLiveUpdatesScoped,
	pollEntityUntilTranslationAvailability,
	pollProviderEntityImportResult,
	searchProviderEntities,
	setUserContentLanguage,
} from "~/fixtures/kernel";
import { findMediaEntitySchema, seedPopulatedProviderEntity } from "~/fixtures/plugins/media";
import {
	assertCompleted,
	assertCondition,
	assertPresent,
	requireObjectRecord,
} from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

function schemaProvider(
	schema: { providers: ReadonlyArray<{ providerSlug: string; providerId: SandboxProviderId }> },
	providerSlug: string,
) {
	const provider = schema.providers.find((candidate) => candidate.providerSlug === providerSlug);
	assertPresent(provider, `Expected a '${providerSlug}' provider on the builtin schema`);
	return provider;
}

describe("live provider smoke (real external APIs)", () => {
	it.live("searches OpenLibrary and imports a real result", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { schema } = yield* findMediaEntitySchema(client, "book");
			const provider = schemaProvider(schema, "book.openlibrary");
			const search = yield* searchProviderEntities(client, {
				page: 1,
				pageSize: 5,
				query: "The Hobbit",
				providerId: provider.providerId,
			});
			expect(search.providerId).toBe(provider.providerId);
			assertCondition(search.items.length > 0, "OpenLibrary returned no results for 'The Hobbit'");
			const firstItem = search.items[0];
			assertPresent(firstItem, "Expected the first OpenLibrary search item");
			const externalId = firstItem.externalId;

			const { jobId: importJobId } = yield* enqueueProviderEntityImport(client, {
				externalId,
				providerId: search.providerId,
			});
			const imported = yield* pollProviderEntityImportResult(client, importJobId);
			assertCompleted(imported, "OpenLibrary import");
			expect(imported.data.name.length).toBeGreaterThan(0);
			expect(imported.data.entitySchemaSlug).toBe(schema.id);
		}),
	);

	it.live("imports a real podcast with more episodes than Apple's lookup returns", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { schema } = yield* findMediaEntitySchema(client, "podcast");
			const provider = schemaProvider(schema, "podcast.itunes");
			const { jobId } = yield* enqueueProviderEntityImport(client, {
				externalId: "1537788786",
				providerId: provider.providerId,
			});
			const imported = yield* pollProviderEntityImportResult(client, jobId);
			assertCompleted(imported, "iTunes podcast import");
			expect(
				requireObjectRecord(imported.data.properties, "Podcast properties must be an object")[
					"totalEpisodes"
				],
			).toBeGreaterThan(200);
		}),
	);

	it.live("translates a real AniList anime title on interest", () =>
		Effect.gen(function* () {
			const auth = yield* createAuthenticatedClient();
			const { client } = auth;
			const { schema } = yield* findMediaEntitySchema(client, "anime");
			const provider = schemaProvider(schema, "anime.anilist");

			const anime = yield* seedPopulatedProviderEntity({
				externalId: "1",
				name: "Cowboy Bebop",
				entitySchemaSlug: schema.id,
				providerId: provider.providerId,
				properties: { description: "Canonical overview of Cowboy Bebop." },
			});

			yield* setUserContentLanguage(client, "ja");
			const beforeInterest = yield* getEntity(client, anime.id);
			expect(beforeInterest.translationStatus.availability).toBe("missing");

			const stream = yield* openLiveUpdatesScoped(auth);
			yield* stream.populate([anime.id]);

			const event = yield* stream.waitForEntityUpdated(anime.id, "translated", {
				timeoutMs: 90_000,
			});
			expect(event.reason).toBe("translated");

			const localized = yield* pollEntityUntilTranslationAvailability(client, anime.id, "complete");
			expect(localized.name).toBe("カウボーイビバップ");
			expect(yield* countEntityTranslations(anime.id)).toBe(1);
		}),
	);
});
