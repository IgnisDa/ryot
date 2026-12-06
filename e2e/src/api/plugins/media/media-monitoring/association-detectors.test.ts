import { SandboxProviderId } from "@ryot-app/contract/schema/brands";
import { mediaPlugin } from "@ryot-app/media-plugin";
import type { FakeHttpServer } from "@ryot-app/testing/fake-http-server";
import { randomUuid } from "@ryot-app/testing/random";
import { compareCodeUnits } from "@ryot-app/ts-utils/order";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	createNotificationChannel,
	enqueueProviderEntityImport,
	fakeProviderDetailsResult,
	markEntityPopulated,
	pollProviderEntityImportResult,
	pollUntil,
	populateRelatedInteractively,
	shippedPluginTestProviders,
	startFakeAppriseServer,
} from "~/fixtures/kernel";
import type { AttachedTestProvider } from "~/fixtures/kernel/sandbox-provider";
import {
	enableMediaMonitoring,
	findMediaEntitySchema,
	seedMediaEntity,
	triggerCronAndWaitForEntity,
} from "~/fixtures/plugins/media";
import { assertCompleted, requireObjectRecord } from "~/support/assertions";
import { afterAll, beforeAll, describe, expect, it, runPromise } from "~/support/effect-test";
import { startIsolatedHarness } from "~/support/isolated-harness";

const movieName = "Association E2E Movie";
const personName = "Association E2E Person";
const movieExternalId = `association-movie-${crypto.randomUUID()}`;
const personExternalId = `association-person-${crypto.randomUUID()}`;

let movieSchemaId: string;
let personEntityId: string;
let fakeApprise: FakeHttpServer;
let movieProvider: AttachedTestProvider;
let personProvider: AttachedTestProvider;
let harness: undefined | Effect.Success<ReturnType<typeof startIsolatedHarness>>;
let target: Effect.Success<ReturnType<typeof startIsolatedHarness>>["target"];
let media: Effect.Success<ReturnType<typeof shippedPluginTestProviders>>;

beforeAll(() =>
	runPromise(
		Effect.gen(function* () {
			fakeApprise = yield* startFakeAppriseServer;
			harness = yield* startIsolatedHarness("Association Detectors");
			target = harness.target;
			media = yield* shippedPluginTestProviders(mediaPlugin.metadata.packageId, target);
			const { client } = yield* createAuthenticatedClient(target);
			const { schema: personSchema } = yield* findMediaEntitySchema(client, "person");
			const { schema: movieSchema } = yield* findMediaEntitySchema(client, "movie");
			const personSchemaId = personSchema.id;
			movieSchemaId = movieSchema.id;
			personProvider = yield* media.attachProvider({
				rootEntitySchemaSlug: personSchemaId,
				slug: `person.association-e2e-${yield* randomUuid}`,
				details: fakeProviderDetailsResult({ name: personName }),
			});
			movieProvider = yield* media.attachProvider({
				rootEntitySchemaSlug: movieSchemaId,
				slug: `movie.association-e2e-${yield* randomUuid}`,
				details: fakeProviderDetailsResult({
					name: movieName,
					relatedEntityGroups: [
						{
							direction: "incoming",
							synchronization: "additive",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "person-to-movie",
							entities: [
								{
									name: personName,
									externalId: personExternalId,
									providerSlug: personProvider.providerSlug,
									relationshipProperties: { roles: ["Actor", "Director"] },
								},
							],
						},
					],
				}),
			});
			const person = yield* seedMediaEntity({
				target,
				properties: {},
				name: personName,
				externalId: personExternalId,
				entitySchemaSlug: personSchemaId,
				providerId: personProvider.providerId,
			});
			personEntityId = person.id;
		}),
	),
);

afterAll(() =>
	runPromise(
		Effect.gen(function* () {
			yield* Effect.promise(() => fakeApprise.stop());
			yield* harness?.stop ?? Effect.void;
		}),
	),
);

it.live("notifies only a credited person's monitor once per role on first media population", () =>
	Effect.gen(function* () {
		const personMonitor = yield* createAuthenticatedClient(target);
		const importer = yield* createAuthenticatedClient(target);
		yield* Effect.all([
			createNotificationChannel(personMonitor.client, {
				channelSpecifics: { kind: "apprise", key: "person-monitor", baseUrl: fakeApprise.url },
			}),
			createNotificationChannel(importer.client, {
				channelSpecifics: { kind: "apprise", key: "media-importer", baseUrl: fakeApprise.url },
			}),
		]);
		yield* enableMediaMonitoring(personMonitor.client, personEntityId);

		const { jobId } = yield* enqueueProviderEntityImport(importer.client, {
			externalId: movieExternalId,
			providerId: SandboxProviderId.make(movieProvider.providerId),
		});
		const result = yield* pollProviderEntityImportResult(importer.client, jobId);
		assertCompleted(result, "association media import");
		yield* populateRelatedInteractively(importer, result.data.id);

		const delivered = yield* pollUntil(
			"association notification delivery",
			Effect.sync(() => {
				const requests = fakeApprise.requests.filter(
					({ path }) => path === "/notify/person-monitor",
				);
				return requests.length === 2 ? requests : null;
			}),
		);
		const bodies = delivered
			.map(({ body }) => requireObjectRecord(body, "Missing association notification body").body)
			.sort((left, right) => compareCodeUnits(String(left), String(right)));
		expect(bodies).toEqual(
			[
				`${personName} has been associated with ${movieName} as Actor`,
				`${personName} has been associated with ${movieName} as Director`,
			].sort(compareCodeUnits),
		);
		expect(fakeApprise.requests.filter(({ path }) => path === "/notify/media-importer")).toEqual(
			[],
		);
	}),
);

function pollAssociationNotification(key: string) {
	return pollUntil(
		`association notification for '${key}'`,
		Effect.sync(() => {
			const requests = fakeApprise.requests.filter(({ path }) => path === `/notify/${key}`);
			return requests.length >= 1 ? requests : null;
		}),
	);
}

describe("dual-writer canonical identity", () => {
	it.live(
		"resolves media-rooted and person-rooted writes to one canonical edge; an identical rewrite is a noop",
		() =>
			Effect.gen(function* () {
				const dwMovieName = "Dual Writer Movie";
				const dwPersonName = "Dual Writer Person";
				const dwMovieSlug = `movie.dual-writer-e2e-${yield* randomUuid}`;
				const dwMovieExternalId = `dual-writer-movie-${yield* randomUuid}`;
				const dwPersonSlug = `person.dual-writer-e2e-${yield* randomUuid}`;
				const { client } = yield* createAuthenticatedClient(target);
				const { schema: personSchema } = yield* findMediaEntitySchema(client, "person");
				const personSchemaId = personSchema.id;
				const dwPersonExternalId = `dual-writer-person-${yield* randomUuid}`;

				const dwPersonProvider = yield* media.attachProvider({
					slug: dwPersonSlug,
					rootEntitySchemaSlug: personSchemaId,
					details: fakeProviderDetailsResult({
						name: dwPersonName,
						relatedEntityGroups: [
							{
								direction: "outgoing",
								synchronization: "authoritative",
								coverage: { status: "complete" },
								relationshipSchemaSlug: "person-to-movie",
								entities: [
									{
										name: dwMovieName,
										providerSlug: dwMovieSlug,
										externalId: dwMovieExternalId,
										relationshipProperties: { roles: ["Actor"] },
									},
								],
							},
						],
					}),
				});
				const dwMovieProvider = yield* media.attachProvider({
					slug: dwMovieSlug,
					rootEntitySchemaSlug: movieSchemaId,
					details: fakeProviderDetailsResult({
						name: dwMovieName,
						relatedEntityGroups: [
							{
								direction: "incoming",
								synchronization: "additive",
								coverage: { status: "complete" },
								relationshipSchemaSlug: "person-to-movie",
								entities: [
									{
										name: dwPersonName,
										providerSlug: dwPersonSlug,
										externalId: dwPersonExternalId,
										relationshipProperties: { roles: ["Actor"] },
									},
								],
							},
						],
					}),
				});

				const person = yield* seedMediaEntity({
					target,
					properties: {},
					name: dwPersonName,
					externalId: dwPersonExternalId,
					entitySchemaSlug: personSchemaId,
					providerId: dwPersonProvider.providerId,
				});
				// Mark the person already-populated so its own later cron refresh below is a
				// rewrite, not a first population — isolating the noop assertion from the
				// initial-population carve-out (covered separately).
				yield* markEntityPopulated(person.id, "full", target);

				const personMonitor = yield* createAuthenticatedClient(target);
				const importer = yield* createAuthenticatedClient(target);
				yield* createNotificationChannel(personMonitor.client, {
					channelSpecifics: {
						kind: "apprise",
						baseUrl: fakeApprise.url,
						key: "dual-writer-monitor",
					},
				});
				yield* enableMediaMonitoring(personMonitor.client, person.id);

				fakeApprise.requests.length = 0;
				const { jobId } = yield* enqueueProviderEntityImport(importer.client, {
					externalId: dwMovieExternalId,
					providerId: SandboxProviderId.make(dwMovieProvider.providerId),
				});
				const imported = yield* pollProviderEntityImportResult(importer.client, jobId);
				assertCompleted(imported, "dual-writer media-rooted import");
				yield* populateRelatedInteractively(importer, imported.data.id);
				const created = yield* pollAssociationNotification("dual-writer-monitor");
				expect(created).toHaveLength(1);
				expect(requireObjectRecord(created[0]?.body, "Missing notification body").body).toBe(
					`${dwPersonName} has been associated with ${dwMovieName} as Actor`,
				);

				// The person's own authoritative outgoing sync now rewrites the same edge with
				// the identical role: it must resolve to the existing canonical row (not a
				// duplicate) and dispatch nothing, since the write is a noop.
				fakeApprise.requests.length = 0;
				yield* triggerCronAndWaitForEntity(personMonitor, person.id);
				expect(
					fakeApprise.requests.filter(({ path }) => path === "/notify/dual-writer-monitor"),
				).toEqual([]);
			}),
	);
});

describe("association lifecycle via cron refresh", () => {
	it.live("notifies only the newly added role on an update, not the already-known one", () =>
		Effect.gen(function* () {
			const ruMovieName = "Role Update Movie";
			const ruPersonName = "Role Update Person";
			const ruMovieSlug = `movie.role-update-e2e-${yield* randomUuid}`;
			const ruMovieExternalId = `role-update-movie-${yield* randomUuid}`;
			const ruPersonSlug = `person.role-update-e2e-${yield* randomUuid}`;
			const { client } = yield* createAuthenticatedClient(target);
			const { schema: personSchema } = yield* findMediaEntitySchema(client, "person");
			const personSchemaId = personSchema.id;
			const ruPersonExternalId = `role-update-person-${yield* randomUuid}`;

			const buildPersonDetails = (roles: string[]) =>
				fakeProviderDetailsResult({
					name: ruPersonName,
					relatedEntityGroups: [
						{
							direction: "outgoing",
							synchronization: "authoritative",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "person-to-movie",
							entities: [
								{
									name: ruMovieName,
									providerSlug: ruMovieSlug,
									externalId: ruMovieExternalId,
									relationshipProperties: { roles },
								},
							],
						},
					],
				});

			const ruPersonProvider = yield* media.attachProvider({
				slug: ruPersonSlug,
				rootEntitySchemaSlug: personSchemaId,
				details: fakeProviderDetailsResult({ name: ruPersonName }),
			});
			const ruMovieProvider = yield* media.attachProvider({
				slug: ruMovieSlug,
				rootEntitySchemaSlug: movieSchemaId,
				details: fakeProviderDetailsResult({
					name: ruMovieName,
					relatedEntityGroups: [
						{
							direction: "incoming",
							synchronization: "additive",
							coverage: { status: "complete" },
							relationshipSchemaSlug: "person-to-movie",
							entities: [
								{
									name: ruPersonName,
									providerSlug: ruPersonSlug,
									externalId: ruPersonExternalId,
									relationshipProperties: { roles: ["Actor"] },
								},
							],
						},
					],
				}),
			});

			const person = yield* seedMediaEntity({
				target,
				properties: {},
				name: ruPersonName,
				externalId: ruPersonExternalId,
				entitySchemaSlug: personSchemaId,
				providerId: ruPersonProvider.providerId,
			});
			const movie = yield* seedMediaEntity({
				target,
				properties: {},
				name: ruMovieName,
				externalId: ruMovieExternalId,
				entitySchemaSlug: movieSchemaId,
				providerId: ruMovieProvider.providerId,
			});
			// Mark the person already-populated so its later cron-driven authoritative sync
			// below is a role update, not a first population — the carve-out would otherwise
			// silence it since the person is both the refresh root and the credited subject.
			yield* markEntityPopulated(person.id, "full", target);

			const personMonitor = yield* createAuthenticatedClient(target);
			yield* createNotificationChannel(personMonitor.client, {
				channelSpecifics: { kind: "apprise", baseUrl: fakeApprise.url, key: "role-update-monitor" },
			});
			yield* enableMediaMonitoring(personMonitor.client, person.id);
			yield* enableMediaMonitoring(personMonitor.client, movie.id);

			fakeApprise.requests.length = 0;
			yield* triggerCronAndWaitForEntity(personMonitor, movie.id);
			const baseline = yield* pollAssociationNotification("role-update-monitor");
			expect(baseline).toHaveLength(1);
			expect(requireObjectRecord(baseline[0]?.body, "Missing notification body").body).toBe(
				`${ruPersonName} has been associated with ${ruMovieName} as Actor`,
			);

			// The movie's additive incoming sync never touches an existing edge's properties
			// (it always preserves them), so the role addition must come from the person's own
			// authoritative outgoing sync instead of re-driving the movie's cron.
			fakeApprise.requests.length = 0;
			yield* media.update(ruPersonProvider.providerSlug, {
				details: buildPersonDetails(["Actor", "Director"]),
			});
			yield* triggerCronAndWaitForEntity(personMonitor, person.id);
			const updated = yield* pollAssociationNotification("role-update-monitor");
			expect(updated).toHaveLength(1);
			expect(requireObjectRecord(updated[0]?.body, "Missing notification body").body).toBe(
				`${ruPersonName} has been associated with ${ruMovieName} as Director`,
			);
		}),
	);

	it.live(
		"silences a monitored person's own first population and a later delete, but permits a fresh notification after re-create",
		() =>
			Effect.gen(function* () {
				const drMovieName = "Delete Recreate Movie";
				const drPersonName = "Delete Recreate Person";
				const { client } = yield* createAuthenticatedClient(target);
				const { schema: personSchema } = yield* findMediaEntitySchema(client, "person");
				const personSchemaId = personSchema.id;
				const drMovieSlug = `movie.delete-recreate-e2e-${yield* randomUuid}`;
				const drMovieExternalId = `delete-recreate-movie-${yield* randomUuid}`;
				const drPersonSlug = `person.delete-recreate-e2e-${yield* randomUuid}`;
				const drPersonExternalId = `delete-recreate-person-${yield* randomUuid}`;

				const movieRelatedEntity = {
					name: drMovieName,
					providerSlug: drMovieSlug,
					externalId: drMovieExternalId,
					relationshipProperties: { roles: ["Actor"] },
				};
				const buildPersonDetails = (entities: ReadonlyArray<typeof movieRelatedEntity>) =>
					fakeProviderDetailsResult({
						name: drPersonName,
						relatedEntityGroups: [
							{
								entities,
								direction: "outgoing",
								synchronization: "authoritative",
								coverage: { status: "complete" },
								relationshipSchemaSlug: "person-to-movie",
							},
						],
					});

				yield* media.attachProvider({
					slug: drMovieSlug,
					rootEntitySchemaSlug: movieSchemaId,
					details: fakeProviderDetailsResult({ name: drMovieName }),
				});
				const drPersonProvider = yield* media.attachProvider({
					slug: drPersonSlug,
					rootEntitySchemaSlug: personSchemaId,
					details: fakeProviderDetailsResult({
						name: drPersonName,
						relatedEntityGroups: [
							{
								direction: "outgoing",
								entities: [movieRelatedEntity],
								synchronization: "authoritative",
								coverage: { status: "complete" },
								relationshipSchemaSlug: "person-to-movie",
							},
						],
					}),
				});

				const person = yield* seedMediaEntity({
					target,
					properties: {},
					name: drPersonName,
					externalId: drPersonExternalId,
					entitySchemaSlug: personSchemaId,
					providerId: drPersonProvider.providerId,
				});

				const personMonitor = yield* createAuthenticatedClient(target);
				yield* createNotificationChannel(personMonitor.client, {
					channelSpecifics: {
						kind: "apprise",
						baseUrl: fakeApprise.url,
						key: "delete-recreate-monitor",
					},
				});
				yield* enableMediaMonitoring(personMonitor.client, person.id);

				// First population of the monitored person is the credited subject's own root:
				// the carve-out silences it even though the edge is genuinely created.
				fakeApprise.requests.length = 0;
				yield* triggerCronAndWaitForEntity(personMonitor, person.id);
				expect(
					fakeApprise.requests.filter(({ path }) => path === "/notify/delete-recreate-monitor"),
				).toEqual([]);

				// An authoritative sync dropping the movie deletes the edge; deletes never notify.
				fakeApprise.requests.length = 0;
				yield* media.update(drPersonProvider.providerSlug, { details: buildPersonDetails([]) });
				yield* triggerCronAndWaitForEntity(personMonitor, person.id);
				expect(
					fakeApprise.requests.filter(({ path }) => path === "/notify/delete-recreate-monitor"),
				).toEqual([]);

				// Re-adding the movie re-creates the edge. The root is no longer on its first
				// population, so the carve-out no longer applies and the fresh create notifies.
				fakeApprise.requests.length = 0;
				yield* media.update(drPersonProvider.providerSlug, {
					details: buildPersonDetails([movieRelatedEntity]),
				});
				yield* triggerCronAndWaitForEntity(personMonitor, person.id);
				const recreated = yield* pollAssociationNotification("delete-recreate-monitor");
				expect(recreated).toHaveLength(1);
				expect(requireObjectRecord(recreated[0]?.body, "Missing notification body").body).toBe(
					`${drPersonName} has been associated with ${drMovieName} as Actor`,
				);
			}),
	);
});
