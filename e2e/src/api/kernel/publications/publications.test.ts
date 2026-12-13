import {
	PUBLICATION_SESSION_HEADER,
	type PublicationMode,
	type PublicationPageReference,
} from "@ryot-io/contract/modules/publications/schemas";
import { encodeEntitySourceReference } from "@ryot-io/contract/modules/ryotql/entity-source";
import { EntitySchemaSlug, type PublicationId } from "@ryot-io/contract/schema/brands";
import { kernelPublicationVisitorParameters } from "@ryot-io/ryotql-recipes/publication-browse";
import { webRequest } from "@ryot-io/testing/web-request";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Effect, Schema } from "effect";

import {
	type Client,
	createAuthenticatedClient,
	createCollection,
	createEntity,
	getApiClient,
	requireRows,
} from "~/fixtures/kernel";
import { activateReadingLogPlugin, visitorAddressHeaders } from "~/fixtures/kernel/publications";
import { diaryWithGuest } from "~/fixtures/kernel/trackers";
import { assertTaggedError } from "~/support/assertions";
import { describe, expect, it } from "~/support/effect-test";

const publishCollection = (client: Client, mode: "live" | "snapshot" = "live") =>
	Effect.gen(function* () {
		const shelf = yield* createCollection(client, { name: "Shelf" });
		const member = yield* createCollection(client, { name: "Member" });
		const outsider = yield* createCollection(client, { name: "Outsider" });
		yield* client.call((c) =>
			c.collections.createMembership({ payload: { entityId: member.id, collectionId: shelf.id } }),
		);
		const { publicationId } = yield* client.call((c) =>
			c.publications.create({
				payload: {
					mode,
					icon: "book",
					title: "Shelf",
					description: null,
					showOwnerName: true,
					page: { kind: "kernel", name: "publication" },
					visitorParameters: kernelPublicationVisitorParameters(mode),
					arguments: {
						source: encodeEntitySourceReference({ kind: "collection", collectionId: shelf.id }),
					},
				},
			}),
		);
		const link = yield* client.call((c) =>
			c.publications.createLink({ payload: { publicationId, expiresAt: null, label: "Friends" } }),
		);
		return { link, shelf, member, outsider, publicationId };
	});

const visitorHeaders = (client: Client, publicationId: PublicationId) =>
	Effect.gen(function* () {
		const link = yield* client.call((c) =>
			c.publications.createLink({ payload: { publicationId, expiresAt: null, label: "Friends" } }),
		);
		const session = yield* getApiClient().call(
			(c) => c.publicationVisits.exchange({ payload: { publicationId, secret: link.secret } }),
			visitorAddressHeaders(),
		);
		return { [PUBLICATION_SESSION_HEADER]: session.sessionToken };
	});

describe("publications", () => {
	it.live("lets an anonymous visitor read only the published entities until revoked", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { link, member, outsider, publicationId } = yield* publishCollection(client);
			const visitor = getApiClient();

			const session = yield* visitor.call(
				(c) => c.publicationVisits.exchange({ payload: { publicationId, secret: link.secret } }),
				visitorAddressHeaders(),
			);
			const headers = { [PUBLICATION_SESSION_HEADER]: session.sessionToken };

			expect(
				yield* client.call((c) => c.publications.status({ payload: { publicationId } })),
			).toEqual({ status: "ready" });

			const page = yield* visitor.call((c) => c.publicationVisits.page(), headers);
			expect(page.publication).toMatchObject({ itemCount: 1, publicationId, title: "Shelf" });
			expect(page.publication.ownerName).not.toBeNull();
			expect(page.context.target).toEqual({ route: null, publicationId, kind: "publication" });

			const apps = yield* client.call((c) => Effect.succeed(c.applications));
			const proposal = yield* apps.previewTracker({
				payload: { retired: false, expectedRevision: 0, design: diaryWithGuest },
			});
			yield* apps.applyTracker({ payload: proposal });
			const after = yield* visitor.call((c) => c.publicationVisits.page(), headers);
			expect(after.publication.itemCount).toBe(1);
			expect(stableStringify(after)).not.toContain("Maya");
			const result = yield* visitor.call(
				(c) => c.publicationVisits.ryotql({ payload: { query: "items" } }),
				headers,
			);
			expect(stableStringify(result)).not.toContain("Maya");
			expect(
				requireRows(result.data["items"], "items").items.map((item) => item["__entityBrowserId"]),
			).toEqual([member.id]);

			const inline = yield* webRequest(`${client.target.apiUrl}/publications/visit/ryotql`, {
				method: "POST",
				headers: { ...headers, "content-type": "application/json" },
				body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
					source: { kind: "inline", document: { queries: {} } },
				}),
			});
			expect(inline.status).toBe(400);

			const overridden = yield* Effect.flip(
				visitor.call(
					(c) =>
						c.publicationVisits.ryotql({
							payload: {
								query: "items",
								arguments: {
									source: encodeEntitySourceReference({
										kind: "collection",
										collectionId: outsider.id,
									}),
								},
							},
						}),
					headers,
				),
			);
			assertTaggedError(overridden, "RyotQLBadRequest");
			expect(overridden.reason).toMatchObject({ code: "invalid-query" });
			const undeclared = yield* Effect.flip(
				visitor.call(
					(c) => c.publicationVisits.ryotql({ payload: { query: "undeclared" } }),
					headers,
				),
			);
			assertTaggedError(undeclared, "RyotQLBadRequest");
			expect(undeclared.reason).toMatchObject({ code: "invalid-query" });

			yield* client.call((c) => c.publications.revokeLink({ payload: { linkId: link.linkId } }));
			const error = yield* Effect.flip(
				visitor.call((c) => c.publicationVisits.ryotql({ payload: { query: "items" } }), headers),
			);
			assertTaggedError(error, "PublicationUnavailable");
			expect(error.reason).toEqual({ code: "revoked" });
		}),
	);

	it.live("refreshes a snapshot by replacing captured results", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { link, shelf, member, outsider, publicationId } = yield* publishCollection(
				client,
				"snapshot",
			);
			const visitor = getApiClient();
			const session = yield* visitor.call(
				(c) => c.publicationVisits.exchange({ payload: { publicationId, secret: link.secret } }),
				visitorAddressHeaders(),
			);
			const headers = { [PUBLICATION_SESSION_HEADER]: session.sessionToken };
			yield* client.call((c) =>
				c.collections.createMembership({
					payload: { entityId: outsider.id, collectionId: shelf.id },
				}),
			);
			const before = yield* visitor.call(
				(c) => c.publicationVisits.ryotql({ payload: { query: "items" } }),
				headers,
			);
			expect(
				requireRows(before.data["items"], "items").items.map((item) => item["__entityBrowserId"]),
			).toEqual([member.id]);
			yield* client.call((c) =>
				c.publications.republish({
					payload: {
						icon: "book",
						publicationId,
						title: "Shelf",
						mode: "snapshot",
						description: null,
						showOwnerName: true,
						visitorParameters: [],
						page: { kind: "kernel", name: "publication" },
						arguments: {
							source: encodeEntitySourceReference({ kind: "collection", collectionId: shelf.id }),
						},
					},
				}),
			);
			const after = yield* visitor.call(
				(c) => c.publicationVisits.ryotql({ payload: { query: "items" } }),
				headers,
			);
			expect(
				sortBy(
					requireRows(after.data["items"], "items").items.map((item) => item["__entityBrowserId"]),
				),
			).toEqual(sortBy([member.id, outsider.id]));
			expect(requireRows(after.data["items"], "items").items).toHaveLength(2);
		}),
	);

	it.live("never authenticates a visitor session as the owner", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { link, publicationId } = yield* publishCollection(client);
			const visitor = getApiClient();
			const session = yield* visitor.call(
				(c) => c.publicationVisits.exchange({ payload: { publicationId, secret: link.secret } }),
				visitorAddressHeaders(),
			);
			const error = yield* Effect.flip(
				visitor.call((c) => c.collections.create({ payload: { name: "Intruder" } }), {
					[PUBLICATION_SESSION_HEADER]: session.sessionToken,
				}),
			);
			assertTaggedError(error, "AuthUnauthorized");
		}),
	);

	it.live("refuses an unknown secret", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const { publicationId } = yield* publishCollection(client);
			const error = yield* Effect.flip(
				getApiClient().call(
					(c) =>
						c.publicationVisits.exchange({ payload: { publicationId, secret: "x".repeat(43) } }),
					visitorAddressHeaders(),
				),
			);
			assertTaggedError(error, "PublicationUnavailable");
			expect(error.reason).toEqual({ code: "not-found" });
		}),
	);

	it.live("shares a private plugin's main screen live and as a snapshot", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const plugin = yield* activateReadingLogPlugin(client);
			const addItem = (name: string) =>
				createEntity(client, {
					name,
					properties: {},
					entitySchema: {
						slug: EntitySchemaSlug.make("item"),
						owner: { kind: "plugin", pluginId: plugin.pluginId },
					},
				});
			yield* addItem("Dune");
			const page: PublicationPageReference = {
				path: "/",
				scope: "user",
				kind: "plugin-route",
				packageId: plugin.packageId,
			};
			const publish = (mode: PublicationMode) =>
				client.call((c) =>
					c.publications.create({
						payload: {
							mode,
							page,
							icon: "book",
							arguments: {},
							description: null,
							title: "My reading",
							showOwnerName: false,
							visitorParameters: [],
						},
					}),
				);
			const visitor = getApiClient();
			const names = (headers: Record<string, string>) =>
				visitor
					.call((c) => c.publicationVisits.ryotql({ payload: { query: "items" } }), headers)
					.pipe(
						Effect.map((result) =>
							requireRows(result.data["items"], "items").items.map((item) => item["name"]),
						),
					);

			const live = yield* publish("live");
			const snapshot = yield* publish("snapshot");
			const liveHeaders = yield* visitorHeaders(client, live.publicationId);
			const snapshotHeaders = yield* visitorHeaders(client, snapshot.publicationId);
			for (const { publicationId } of [live, snapshot]) {
				expect(
					yield* client.call((c) => c.publications.status({ payload: { publicationId } })),
				).toEqual({ status: "ready" });
			}

			const visit = yield* visitor.call((c) => c.publicationVisits.page(), liveHeaders);
			expect(visit.context.target).toEqual({
				kind: "publication",
				publicationId: live.publicationId,
				route: { path: "/", scope: "user", packageId: plugin.packageId },
			});
			expect(visit.context.renderer).toMatchObject({ kind: "plugin", pluginId: plugin.pluginId });
			expect(yield* names(liveHeaders)).toEqual(["Dune"]);
			expect(yield* names(snapshotHeaders)).toEqual(["Dune"]);

			yield* addItem("Emma");
			expect(yield* names(liveHeaders)).toEqual(["Dune", "Emma"]);
			expect(yield* names(snapshotHeaders)).toEqual(["Dune"]);

			for (const headers of [liveHeaders, snapshotHeaders]) {
				const inline = yield* webRequest(`${client.target.apiUrl}/publications/visit/ryotql`, {
					method: "POST",
					headers: { ...headers, "content-type": "application/json" },
					body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
						source: { kind: "inline", document: { queries: {} } },
					}),
				});
				expect(inline.status).toBe(400);
				const undeclared = yield* Effect.flip(
					visitor.call(
						(c) => c.publicationVisits.ryotql({ payload: { query: "undeclared" } }),
						headers,
					),
				);
				assertTaggedError(undeclared, "RyotQLBadRequest");
				expect(undeclared.reason).toMatchObject({ code: "invalid-query" });
			}
		}),
	);
});
