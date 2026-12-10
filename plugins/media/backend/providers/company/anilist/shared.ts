import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { numericExternalId } from "../../../lib/external-id";
import { MediaSandboxError } from "../../../lib/failures";
import {
	anilistConnection,
	anilistInventory,
	anilistInventoryGroups,
	anilistQueries,
	anilistRelated,
	anilistRequest,
	searchAnilistPage,
} from "../../../lib/vendors/anilist";

export const search = defineProviderOperation("search", (input, host) =>
	searchAnilistPage(host, input, anilistQueries.studioSearch, (page) =>
		(page.studios ?? []).flatMap((studio) =>
			studio?.name.trim() ? [{ title: studio.name, externalId: String(studio.id) }] : [],
		),
	),
);

const studioPage = (host: Parameters<typeof anilistRequest>[0], externalId: string, page: number) =>
	Effect.gen(function* () {
		const id = yield* numericExternalId(externalId, "AniList studio");
		const { Studio: studio } = yield* anilistRequest(host, anilistQueries.studioDetails, {
			id,
			page,
		});
		if (!studio) {
			return yield* new MediaSandboxError({ message: "AniList returned no studio data" });
		}
		const media = yield* anilistConnection("studio media", studio.media, studio.media?.edges);
		const inventory = anilistInventory(
			media.items.map(({ node }) => ({
				node,
				properties: { roles: [], roleCodes: ["studio" as const] },
			})),
			media.hasNextPage,
			page,
		);
		return { studio, inventory };
	});

export const related = defineProviderOperation("related", (input, host) =>
	anilistRelated("company", input, (page) =>
		studioPage(host, input.externalId, page).pipe(Effect.map(({ inventory }) => inventory)),
	),
);

export const details = defineProviderOperation("details", (input, host) =>
	studioPage(host, input.externalId, 1).pipe(
		Effect.map(({ studio, inventory }) => ({
			name: studio.name,
			relatedEntityGroups: anilistInventoryGroups("company", inventory),
			properties: {
				images: [],
				alternateNames: [],
				sourceUrl: studio.siteUrl ?? `https://anilist.co/studio/${input.externalId}`,
			},
		})),
	),
);
