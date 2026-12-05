import { providerOperationScriptSlug } from "@ryot-app/contract/modules/plugins/provider-inputs";
import { EntitySchemaSlug } from "@ryot-app/contract/schema/brands";
import { randomUuid } from "@ryot-app/testing/random";
import { Effect } from "effect";

import {
	type Client,
	countEntityTranslations,
	createAuthenticatedClient,
	enqueueSandboxScript,
	fakeProviderDetailsResult,
	fakeProviderTranslations,
	getApiClient,
	getEntity,
	getEntityTranslationRow,
	GRACE_WINDOW_MS,
	installTestProvider,
	namespaceInstallation,
	openLiveUpdatesScoped,
	pollEntityUntilTranslationAvailability,
	pollSandboxResult,
	pollUntil,
	requireCompletedSandboxValue,
	seedEntity,
	seedEntityTranslation,
	seedPopulatedEntity,
	setUserContentLanguage,
	testProviderEntitySchema,
	uninstallTestProvider,
} from "~/fixtures/kernel";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import type { InstalledTestProvider } from "~/fixtures/kernel/sandbox-provider";
import { testPluginEntitySchema } from "~/fixtures/kernel/test-plugin";
import { requireObjectRecord, requirePresent } from "~/support/assertions";
import { afterAll, beforeAll, describe, expect, it, runPromise } from "~/support/effect-test";

const CANONICAL_LANGUAGE = "en";
const TRANSLATED_ES_NAME = "Título Traducido E2E";
const TRANSLATED_ES_DESCRIPTION = "Descripción traducida E2E.";
const POPULATED_NAME = "E2E Populated Movie";
const ENTITY_SCHEMA_SLUG = "movie";

let provider: InstalledTestProvider;
let providerClient: Client;
let providerUserId: string;

const seedPopulatedMovie = (name: string) =>
	seedPopulatedEntity({
		name,
		providerId: provider.providerId,
		entitySchema: testProviderEntitySchema(provider),
		externalId: `e2e-translate-${crypto.randomUUID()}`,
		properties: { description: `Canonical overview of ${name}.` },
	});

const askForEntities = (auth: { client: Client }, entityIds: string[]) =>
	Effect.gen(function* () {
		const stream = yield* openLiveUpdatesScoped(auth);
		yield* stream.populate(entityIds);
		return { stream };
	});

describe("entity translation via client-declared interest", () => {
	beforeAll(() =>
		runPromise(
			Effect.gen(function* () {
				provider = yield* installTestProvider({
					scope: "system",
					rootEntitySchemaSlug: ENTITY_SCHEMA_SLUG,
					resolve: { externalId: "resolved-e2e-movie" },
					client: (yield* createAuthenticatedClient()).client,
					information: { source: "e2e", canonicalLanguage: CANONICAL_LANGUAGE },
					details: fakeProviderDetailsResult({
						name: POPULATED_NAME,
						properties: { description: "Populated by the e2e fake provider." },
					}),
					translations: fakeProviderTranslations({
						es: {
							name: TRANSLATED_ES_NAME,
							properties: { description: TRANSLATED_ES_DESCRIPTION },
						},
					}),
				});
				({ client: providerClient, userId: providerUserId } = yield* createAuthenticatedClient());
			}),
		),
	);

	afterAll(() => runPromise(uninstallTestProvider(provider)));

	it.live("executes the installed resolve operation independently", () =>
		Effect.gen(function* () {
			const { jobId } = yield* enqueueSandboxScript(providerUserId, {
				lane: "interactive",
				context: { operation: "resolve", input: { value: "tt-e2e", identifierType: "imdb" } },
				scriptId: requirePresent(
					provider.scriptIds[providerOperationScriptSlug(provider.providerSlug, "resolve")],
					"provider resolve script",
				),
			});
			const value = requireObjectRecord(
				requireCompletedSandboxValue(
					yield* pollSandboxResult(providerUserId, jobId),
					"resolve job",
				),
				"Expected resolve result to be an object",
			);
			expect(value.externalId).toBe("resolved-e2e-movie");
		}),
	);

	it.live("reports pending, translates on interest, then shares the overlay across users", () =>
		Effect.gen(function* () {
			const auth = { client: providerClient };
			const { client } = auth;
			const movie = yield* seedPopulatedMovie("Canonical Fight Club");

			yield* setUserContentLanguage(client, "es");

			const beforeInterest = yield* getEntity(client, movie.id);
			expect(beforeInterest.translationStatus.availability).toBe("missing");
			expect(beforeInterest.name).toBe("Canonical Fight Club");

			const { stream } = yield* askForEntities(auth, [movie.id]);
			const event = yield* stream.waitForEntityUpdated(movie.id, "translated", {
				timeoutMs: 30_000,
			});
			expect(event.reason).toBe("translated");

			const localizedRead = yield* pollEntityUntilTranslationAvailability(
				client,
				movie.id,
				"complete",
			);
			expect(localizedRead.name).toBe(TRANSLATED_ES_NAME);

			const { client: clientB } = yield* createAuthenticatedClient();
			yield* setUserContentLanguage(clientB, "es");
			const sharedRead = yield* getEntity(clientB, movie.id);
			expect(sharedRead.translationStatus.availability).toBe("complete");
			expect(sharedRead.name).toBe(TRANSLATED_ES_NAME);
			expect(yield* countEntityTranslations(movie.id)).toBe(1);
		}),
	);

	it.live("negative-caches when the provider has no translation and does not refetch", () =>
		Effect.gen(function* () {
			const auth = { client: providerClient };
			const { client } = auth;
			const movie = yield* seedPopulatedMovie("Canonical The Godfather");

			yield* setUserContentLanguage(client, "sv");

			const firstRead = yield* getEntity(client, movie.id);
			expect(firstRead.translationStatus.availability).toBe("missing");

			const { stream } = yield* askForEntities(auth, [movie.id]);
			const event = yield* stream.waitForEntityUpdated(movie.id, "translated", {
				timeoutMs: 30_000,
			});
			expect(event.reason).toBe("translated");

			const settledRead = yield* pollUntil(
				"negative-cache translation request succeeded",
				getEntity(client, movie.id).pipe(
					Effect.map((entity) =>
						entity.translationStatus.availability === "none" &&
						entity.translationStatus.state === "succeeded"
							? entity
							: null,
					),
				),
			);
			expect(settledRead.translationStatus.state).toBe("succeeded");
			expect(settledRead.name).toBe("Canonical The Godfather");

			const overlay = yield* getEntityTranslationRow({ language: "sv", entityId: movie.id });
			expect(overlay?.name ?? null).toBeNull();
			expect(overlay?.properties?.description ?? null).toBeNull();
			expect(yield* countEntityTranslations(movie.id)).toBe(1);
		}),
	);

	it.live(
		"translates an explicitly supported child schema with large unselected canonical content",
		() =>
			Effect.gen(function* () {
				const auth = yield* createAuthenticatedClient();
				const childProvider = yield* Effect.acquireRelease(
					installTestProvider({
						scope: "system",
						client: auth.client,
						rootEntitySchemaSlug: "record",
						translations: { es: { name: "Parte traducida" } },
						information: { source: "e2e", canonicalLanguage: "en" },
						details: fakeProviderDetailsResult({ name: "Canonical parent" }),
						translationInputs: { record: [], "record-part": ["parentExternalId", "position"] },
						entitySchemas: [
							testPluginEntitySchema({ slug: "record" }),
							testPluginEntitySchema({
								slug: "record-part",
								propertiesSchema: {
									fields: {
										position: {
											type: "integer",
											description: "Position",
											label: manifestText("Position"),
										},
										parentExternalId: {
											type: "string",
											description: "Parent ID",
											label: manifestText("Parent"),
										},
										description: {
											type: "string",
											translatable: true,
											description: "Description",
											label: manifestText("Description"),
										},
									},
								},
							}),
						],
					}),
					uninstallTestProvider,
				);
				yield* getApiClient().adminCall((contract) =>
					contract.testSupport.reconcilePluginInstallations(),
				);
				yield* namespaceInstallation(auth.client, childProvider.pluginId);
				const child = yield* seedPopulatedEntity({
					name: "Canonical child",
					providerId: childProvider.providerId,
					externalId: `child-${yield* randomUuid}`,
					properties: {
						position: 1,
						parentExternalId: "parent-1",
						description: "x".repeat(100_000),
					},
					entitySchema: {
						...testProviderEntitySchema(childProvider),
						slug: EntitySchemaSlug.make("record-part"),
					},
				});
				yield* setUserContentLanguage(auth.client, "es");
				const { stream } = yield* askForEntities(auth, [child.id]);
				yield* stream.waitForEntityUpdated(child.id, "translated", { timeoutMs: 30_000 });
				const localized = yield* pollEntityUntilTranslationAvailability(
					auth.client,
					child.id,
					"complete",
				);
				expect(localized.name).toBe("Parte traducida");
				expect(yield* countEntityTranslations(child.id)).toBe(1);
			}),
	);

	it.live(
		"renders canonical without fetching when the resolved language is canonical or unset",
		() =>
			Effect.gen(function* () {
				const canonical = yield* createAuthenticatedClient();
				const { client } = canonical;
				const movie = yield* seedPopulatedMovie("Canonical The Shawshank Redemption");

				yield* setUserContentLanguage(client, CANONICAL_LANGUAGE);
				const canonicalPreferenceRead = yield* getEntity(client, movie.id);
				expect(canonicalPreferenceRead.translationStatus.availability).toBe("none");
				expect(canonicalPreferenceRead.name).toBe("Canonical The Shawshank Redemption");
				expect(yield* countEntityTranslations(movie.id)).toBe(0);
				const canonicalInterest = yield* askForEntities(canonical, [movie.id]);
				yield* canonicalInterest.stream.expectNoEntityUpdated(movie.id, {
					windowMs: GRACE_WINDOW_MS,
				});
				expect(yield* countEntityTranslations(movie.id)).toBe(0);

				const noPreference = yield* createAuthenticatedClient();
				const { client: noPreferenceClient } = noPreference;
				const noPreferenceRead = yield* getEntity(noPreferenceClient, movie.id);
				expect(noPreferenceRead.translationStatus.availability).toBe("none");
				expect(noPreferenceRead.name).toBe("Canonical The Shawshank Redemption");
				expect(yield* countEntityTranslations(movie.id)).toBe(0);
				const noPreferenceInterest = yield* askForEntities(noPreference, [movie.id]);
				yield* noPreferenceInterest.stream.expectNoEntityUpdated(movie.id, {
					windowMs: GRACE_WINDOW_MS,
				});
				expect(yield* countEntityTranslations(movie.id)).toBe(0);
			}),
	);

	it.live("keeps one overlay row across concurrent and repeated upserts", () =>
		Effect.gen(function* () {
			const movie = yield* seedPopulatedMovie("Canonical Heat");
			const first = {
				name: "Hitze",
				language: "de",
				entityId: movie.id,
				properties: { description: "Erste Beschreibung." },
			};

			const [firstWrite, concurrentWrite] = yield* Effect.all(
				[seedEntityTranslation(first), seedEntityTranslation(first)],
				{ concurrency: "unbounded" },
			);
			expect(concurrentWrite).toEqual(firstWrite);
			expect(yield* countEntityTranslations(movie.id)).toBe(1);

			const updated = yield* seedEntityTranslation({
				...first,
				name: "Hitze Neu",
				properties: { description: "Zweite Beschreibung." },
			});

			const overlay = yield* getEntityTranslationRow({ language: "de", entityId: movie.id });
			expect(overlay).toMatchObject(updated);
			expect(updated).toEqual(firstWrite);
			expect(overlay?.name).toBe("Hitze Neu");
			expect(overlay?.properties?.description).toBe("Zweite Beschreibung.");
			expect(yield* countEntityTranslations(movie.id)).toBe(1);
		}),
	);

	it.live("populates then translates an unpopulated entity from one interest declaration", () =>
		Effect.gen(function* () {
			const auth = { client: providerClient };
			const { client } = auth;
			const seeded = yield* seedEntity({
				userId: null,
				properties: {},
				name: "Partial Pulp Fiction",
				providerId: provider.providerId,
				entitySchema: testProviderEntitySchema(provider),
				externalId: `e2e-translate-unpopulated-${yield* randomUuid}`,
			});

			yield* setUserContentLanguage(client, "es");

			const { stream } = yield* askForEntities(auth, [seeded.id]);
			const populatedEvent = yield* stream.waitForEntityUpdated(seeded.id, "populated", {
				timeoutMs: 30_000,
			});
			expect(populatedEvent.reason).toBe("populated");
			yield* stream.populate([seeded.id]);
			const translatedEvent = yield* stream.waitForEntityUpdated(seeded.id, "translated", {
				timeoutMs: 30_000,
			});
			expect(translatedEvent.reason).toBe("translated");

			const reasons = stream
				.getEntityUpdatedFrames()
				.filter((frame) => frame.entityId === seeded.id)
				.map((frame) => frame.reason);
			expect(reasons).toContain("enrichment-updated");
			expect(reasons.filter((reason) => reason !== "enrichment-updated")).toEqual([
				"populated",
				"translated",
			]);

			const populated = yield* getEntity(client, seeded.id);
			expect(populated.populatedAt).not.toBeNull();
			const localized = yield* pollEntityUntilTranslationAvailability(
				client,
				seeded.id,
				"complete",
			);
			expect(localized.name).toBe(TRANSLATED_ES_NAME);
			expect(yield* countEntityTranslations(seeded.id)).toBe(1);
		}),
	);
});
