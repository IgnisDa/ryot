import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { startFakeHttpServerScoped } from "@ryot-io/testing/fake-http-server";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	createIntegration,
	markEntityPopulated,
	waitForEventWithSchema,
} from "~/fixtures/kernel";
import {
	findMediaEntitySchema,
	mediaFixtureInstallation,
	seedMediaEntity,
} from "~/fixtures/plugins/media";
import { requirePresent } from "~/support/assertions";
import {
	allowIntegration,
	openConnectedExtension,
	openPopup,
	playVideo,
	startVideoWebsites,
	VIDEO_SECONDS,
} from "~/support/browser-extension";
import { expect, it } from "~/support/effect-test";
import { startIsolatedApiServer } from "~/support/isolated-harness";

const FILM = { id: 940_551, title: "Moonrise Harbour", release_date: "2024-03-01" };

it.live("records a film watched on a website under its TMDB movie", () =>
	Effect.gen(function* () {
		const tmdb = yield* startFakeHttpServerScoped((url) => {
			const found = url.pathname === "/3/search/movie" ? [FILM] : [];
			return Response.json({
				page: 1,
				results: found,
				total_pages: 1,
				total_results: found.length,
			});
		});
		const { target } = yield* startIsolatedApiServer({
			label: "Streaming websites",
			extraEnv: { RYOT_PLUGIN__RYOT__MEDIA__TMDB_URL: tmdb.url },
		});
		const { email, client, password } = yield* createAuthenticatedClient(target);
		const { schema } = yield* findMediaEntitySchema(client, "movie");
		const provider = requirePresent(
			schema.providers.find(({ providerSlug }) => providerSlug === "movie.tmdb"),
			"Expected TMDB movie provider",
		);
		const film = yield* seedMediaEntity({
			target,
			properties: {},
			name: FILM.title,
			externalId: String(FILM.id),
			entitySchemaSlug: schema.id,
			providerId: provider.providerId,
		});
		yield* markEntityPopulated(film.id, "full", target);
		yield* createIntegration(client, {
			providerSpecifics: {},
			provider: {
				slug: "streaming_websites",
				owner: definitionOwner((yield* mediaFixtureInstallation(target)).id),
			},
		});

		const at = yield* startVideoWebsites;
		const { setup, browser } = yield* openConnectedExtension({ email, password }, target);
		yield* allowIntegration(setup, "Streaming websites");
		const page = yield* browser.newPage;
		yield* page.goto(at("films", `/watch?title=${encodeURIComponent(FILM.title)}`));
		yield* playVideo(page, VIDEO_SECONDS / 2);

		const popup = yield* openPopup(browser, page);
		yield* popup.getByText(`Recording “${FILM.title}”`).waitFor();
		const progress = yield* waitForEventWithSchema(client, film.id, "progress");
		expect(progress.properties).toMatchObject({ consumedOn: ["films.localhost"] });
		expect(Math.round(Number(progress.properties["progressPercent"]))).toBe(50);
	}),
);
