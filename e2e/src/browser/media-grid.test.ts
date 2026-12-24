import { savedViewPath } from "@ryot-io/contract/modules/plugins/navigation";
import { mediaPlugin } from "@ryot-io/media-plugin";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Option } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { createAuthenticatedClient, createCollection, createEntity } from "~/fixtures/kernel";
import { findMediaEntitySchema, insertLibraryMembership } from "~/fixtures/plugins/media";
import { requirePresent } from "~/support/assertions";
import { signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";
import { getFrontendUrl } from "~/support/harness-target";

const measureCard = Effect.fn(function* (view: Playwright.FrameLocator, entityId: string) {
	const card = view.locator(`article[data-entity-id="${entityId}"]`);
	const boxOf = (locator: Playwright.Locator) =>
		locator
			.boundingBox()
			.pipe(
				Effect.map((box) =>
					requirePresent(Option.getOrUndefined(box), `Card ${entityId} is not visible`),
				),
			);
	yield* card.waitFor({ state: "visible" });
	const [frame, artwork, text] = yield* Effect.all([
		boxOf(card),
		boxOf(card.locator("a").first()),
		boxOf(card.locator("> div").last()),
	]);
	return {
		textTop: Math.round(text.y),
		artworkHeight: Math.round(artwork.height),
		spaceAbove: Math.round(artwork.y - frame.y),
		artworkBottom: Math.round(artwork.y + artwork.height),
	};
});

it.live("sizes each grid row to its tallest artwork and lines titles up below it", () =>
	Effect.gen(function* () {
		const { email, client, password } = yield* createAuthenticatedClient();
		const suffix = yield* randomUuid;
		const collection = yield* createCollection(client, { name: `Shapes ${suffix}` });
		const [movie, audiobook, video] = yield* Effect.all(
			(["movie", "audiobook", "video"] as const).map((slug) =>
				Effect.gen(function* () {
					const { schema } = yield* findMediaEntitySchema(client, slug);
					const { id } = yield* createEntity(client, {
						properties: {},
						name: `${slug} ${suffix}`,
						entitySchema: schema.reference,
					});
					yield* insertLibraryMembership(client, { mediaEntityId: id });
					yield* client.call((api) =>
						api.collections.createMembership({
							payload: { entityId: id, collectionId: collection.id },
						}),
					);
					return id;
				}),
			),
		);
		const page = yield* (yield* Playwright.Browser).newPage({
			viewport: { width: 1280, height: 900 },
		});
		const view = page.locator("iframe").contentFrame();
		yield* signInThroughHostedOAuth(page, email, password);

		yield* page.goto(`${getFrontendUrl()}/e/${collection.id}`);
		const poster = yield* measureCard(view, requirePresent(movie, "Missing movie"));
		const square = yield* measureCard(view, requirePresent(audiobook, "Missing audiobook"));
		const still = yield* measureCard(view, requirePresent(video, "Missing video"));
		expect(poster.spaceAbove).toBe(0);
		expect(square.artworkHeight).toBeLessThan(poster.artworkHeight);
		expect(still.artworkHeight).toBeLessThan(square.artworkHeight);
		for (const card of [square, still]) {
			expect(card.textTop).toBe(poster.textTop);
			expect(card.artworkBottom).toBe(poster.artworkBottom);
		}

		yield* page.goto(
			`${getFrontendUrl()}${savedViewPath({ kind: "plugin", slug: "all-audiobooks", packageId: mediaPlugin.metadata.packageId })}`,
		);
		const alone = yield* measureCard(view, requirePresent(audiobook, "Missing audiobook"));
		expect(alone.spaceAbove).toBe(0);
	}).pipe(PlaywrightSpawner.withBrowser),
);
