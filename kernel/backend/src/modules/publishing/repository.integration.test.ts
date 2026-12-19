import { expect } from "bun:test";

import type { PageDraft, PageSection } from "@ryot-io/contract/modules/publishing/schemas";
import { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, sql } from "drizzle-orm";
import { DateTime, Effect, Layer } from "effect";

import { revisionDatabaseLayer } from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import {
	entity,
	hiddenEntity,
	relationship,
	sharedLink,
	sharedSection,
} from "#schema/tables/combined";

import { PublishingRepository } from "./repository";

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");

const source = {
	id: "list",
	include: [],
	kind: "list",
	show: "gallery",
	keepUpdated: true,
	source: { kind: "collection", id: EntityId.make("collection") },
} satisfies PageSection;
const draftOf = (title: string): PageDraft => ({
	title,
	byline: true,
	accent: "default",
	sections: [source],
});

const address = (handle: string, path?: string) => ({
	handle,
	embed: false,
	indexed: false,
	...(path ? { path } : {}),
});

const addItem = Effect.fnUntraced(function* (id: string) {
	const db = yield* DatabaseSession;
	yield* db.run((q) =>
		q
			.insert(entity)
			.values({ id, name: id, userId: owner, properties: {}, entitySchemaSlug: "item" }),
	);
});

/** A page with one updating list, open through the link hash `${id}-link`. */
const publish = Effect.fnUntraced(function* (
	id: string,
	rows: readonly {
		readonly part?: string;
		readonly subject: string;
		readonly membershipId?: string;
	}[],
	user: UserId = owner,
) {
	const db = yield* DatabaseSession;
	const repo = yield* PublishingRepository;
	yield* repo.create(user, id, draftOf(id));
	yield* repo.replaceEdition(id, `${id}-edition`, {
		coverId: null,
		byline: "Owner",
		community: false,
		draft: draftOf(id),
		sections: [
			{
				source,
				rule: {},
				position: 0,
				columns: [],
				kind: "list",
				digest: "first",
				id: `${id}-section`,
				nextRefreshAt: DateTime.toDateUtc(DateTime.makeUnsafe(0)),
			},
		],
		rows: rows.map(({ part, subject, membershipId }, ordinal) => ({
			ordinal,
			subject,
			values: {},
			name: subject,
			part: part ?? null,
			sectionId: `${id}-section`,
			membershipId: membershipId ?? null,
			key: `${subject}-${part ?? "main"}`,
			memberOnly: membershipId !== undefined,
		})),
	});
	yield* db.run((q) =>
		q
			.insert(sharedLink)
			.values({
				pageId: id,
				id: `${id}-own`,
				linkHash: `${id}-link`,
				secret: { keyId: "", nonce: "", ciphertext: "" },
			}),
	);
});

const namesOn = Effect.fnUntraced(function* (id: string) {
	const repo = yield* PublishingRepository;
	const rows = yield* repo.readRows(id, `${id}-link`, `${id}-section`, {});
	return rows.map(({ key }) => key);
});

layer(PublishingRepository.layer.pipe(Layer.provideMerge(revisionDatabaseLayer)))((test) => {
	test.effect(
		"stops showing items that were hidden or taken out of their collection",
		() =>
			Effect.gen(function* () {
				const db = yield* DatabaseSession;
				for (const id of ["collection", "stays", "leaves", "hides"]) {
					yield* addItem(id);
				}
				yield* db.run((q) =>
					q
						.insert(relationship)
						.values({
							userId: owner,
							id: "membership",
							properties: { rank: 1 },
							sourceEntityId: "leaves",
							targetEntityId: "collection",
							relationshipSchemaSlug: "member-of",
						}),
				);
				yield* publish("visible", [
					{ subject: "stays" },
					{ subject: "hides" },
					{ subject: "leaves", membershipId: "membership" },
				]);
				yield* publish("whole", [{ subject: "hides" }, { part: "part", subject: "stays" }]);
				expect(yield* namesOn("visible")).toEqual(["stays-main", "hides-main", "leaves-main"]);
				yield* db.run((q) => q.delete(relationship).where(eq(relationship.id, "membership")));
				expect(yield* namesOn("visible")).toEqual(["stays-main", "hides-main"]);
				yield* db.run((q) =>
					q.insert(hiddenEntity).values({ userId: owner, entityId: "hides", entityName: "hides" }),
				);
				expect(yield* namesOn("visible")).toEqual(["stays-main"]);
				expect(yield* namesOn("whole")).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"checks every read against the page as it is now",
		() =>
			Effect.gen(function* () {
				const db = yield* DatabaseSession;
				const repo = yield* PublishingRepository;
				yield* publish("revoked", [{ subject: "a" }]);
				expect(yield* repo.exchange("revoked", "revoked-link")).toBe(true);
				expect(yield* repo.exchange("revoked", "guess")).toBe(false);
				expect((yield* repo.readEdition("revoked", "revoked-link"))?.byline).toBe("Owner");
				yield* db.run((q) =>
					q
						.update(sharedLink)
						.set({ expiresAt: sql`now()-interval '1 second'` })
						.where(eq(sharedLink.pageId, "revoked")),
				);
				expect(yield* repo.exchange("revoked", "revoked-link")).toBe(false);
				expect(yield* repo.readEdition("revoked", "revoked-link")).toBeUndefined();
				expect(yield* namesOn("revoked")).toEqual([]);
				yield* publish("withdrawn", [{ subject: "a" }]);
				yield* repo.withdraw("withdrawn");
				expect(yield* repo.find(owner, "withdrawn")).toMatchObject({
					published: false,
					audience: "private",
					draft: draftOf("withdrawn"),
				});
				expect(yield* namesOn("withdrawn")).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"keeps the newer draft, and a page away from other accounts",
		() =>
			Effect.gen(function* () {
				const repo = yield* PublishingRepository;
				yield* repo.create(owner, "draft", draftOf("First"));
				expect(yield* repo.save(owner, "draft", 0, draftOf("Second"))).toBe(1);
				expect(yield* repo.save(owner, "draft", 0, draftOf("Older"))).toBeNull();
				expect(yield* repo.save(recipient, "draft", 1, draftOf("Theirs"))).toBeNull();
				expect((yield* repo.find(owner, "draft"))?.draft.title).toBe("Second");
				expect(yield* repo.find(recipient, "draft")).toBeUndefined();
			}),
		testTimeout,
	);

	test.effect(
		"gives a profile name to one person, who keeps one",
		() =>
			Effect.gen(function* () {
				const db = yield* DatabaseSession;
				const repo = yield* PublishingRepository;
				yield* publish("mine", [{ subject: "a" }]);
				yield* publish("second", [{ subject: "a" }]);
				yield* publish("theirs", [{ subject: "a" }], recipient);
				const claim = (user: UserId, page: string, to: ReturnType<typeof address>) =>
					db.transaction(repo.makePublic(user, page, to, `${page}-key`));
				expect(yield* claim(owner, "mine", address("maya"))).toBe(true);
				expect(yield* claim(owner, "second", address("maya"))).toBe(false);
				expect(yield* claim(owner, "second", address("other", "books"))).toBe(false);
				expect(yield* claim(owner, "second", address("maya", "books"))).toBe(true);
				expect(yield* claim(recipient, "theirs", address("maya", "films"))).toBe(false);
				expect((yield* repo.resolvePublic("/@maya/books", false))?.title).toBe("second");
				expect(yield* repo.resolvePublic("/@maya/books", true)).toBeUndefined();
			}),
		testTimeout,
	);

	test.effect(
		"refreshes sections that are due, backs off after failures and lets a stopped one rest",
		() =>
			Effect.gen(function* () {
				const db = yield* DatabaseSession;
				const repo = yield* PublishingRepository;
				const due = Effect.map(repo.due, (found) =>
					found.map(({ id }) => id).filter((id) => id.startsWith("due")),
				);
				const makeDue = db.run((q) =>
					q
						.update(sharedSection)
						.set({ nextRefreshAt: sql`now()-interval '1 minute'` })
						.where(eq(sharedSection.id, "due-section")),
				);
				const attention = Effect.map(repo.find(owner, "due"), (page) => page?.attention);
				yield* publish("due", [{ subject: "a" }]);
				expect(yield* due).toEqual(["due-section"]);
				const row = {
					key: "b",
					name: "b",
					ordinal: 0,
					values: {},
					subject: "b",
					sectionId: "due-section",
				};
				const content = { columns: [], digest: "second", kind: "list" as const };
				expect(yield* repo.replaceRows("due-section", "due", content, [row])).toBe(true);
				expect(yield* namesOn("due")).toEqual(["b"]);
				expect(yield* due).toEqual([]);
				for (const expected of [false, false, true]) {
					yield* makeDue;
					yield* repo.reschedule("due-section", "failed");
					expect(yield* attention).toBe(expected);
				}
				yield* repo.reschedule("due-section", "unchanged");
				expect(yield* attention).toBe(false);
				yield* repo.reschedule("due-section", "stopped");
				yield* repo.reschedule("due-section", "unchanged");
				expect(yield* due).toEqual([]);
				expect(yield* attention).toBe(true);
				expect(yield* repo.replaceRows("due-section", "due", content, [])).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"keeps images the page still shows and drops the rest",
		() =>
			Effect.gen(function* () {
				const repo = yield* PublishingRepository;
				yield* repo.create(owner, "images", draftOf("images"));
				yield* repo.addImages(
					["shown", "unused", "unreadable"].map((id) => ({
						id,
						source: id,
						pageId: "images",
						jpeg: id === "unreadable" ? null : "data:image/jpeg;base64,AA==",
					})),
				);
				yield* repo.replaceEdition("images", "images-edition", {
					rows: [],
					byline: null,
					sections: [],
					coverId: "shown",
					community: false,
					draft: draftOf("images"),
				});
				expect((yield* repo.images("images")).map(({ id }) => id)).toEqual(["shown"]);
			}),
		testTimeout,
	);
});
