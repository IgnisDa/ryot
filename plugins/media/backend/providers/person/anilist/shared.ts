import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { stringValue } from "@ryot-io/plugin-backend-sdk/wire";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";

import { normalizeAnilistDescription } from "../../../lib/anilist-description";
import { numericExternalId } from "../../../lib/external-id";
import { MediaSandboxError } from "../../../lib/failures";
import { remoteImages } from "../../../lib/remote-images";
import { creditRoleProperties } from "../../../lib/role-accumulator";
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
	searchAnilistPage(host, input, anilistQueries.staffSearch, (page) =>
		(page.staff ?? []).flatMap((staff) => {
			const name = stringValue(staff?.name?.full);
			if (!staff || !name) {
				return [];
			}
			const image = staff.image?.medium;
			const birthYear = staff.dateOfBirth?.year;
			return [
				{
					title: name,
					externalId: String(staff.id),
					...(image ? { imageUrl: image } : {}),
					...(birthYear ? { metadata: [birthYear] as const } : {}),
				},
			];
		}),
	),
);

const formatFuzzyDate = (
	date: null | {
		readonly day: null | number;
		readonly year: null | number;
		readonly month: null | number;
	},
) =>
	date !== null && date.year !== null && date.month !== null && date.day !== null
		? DateTime.formatIsoDateUtc(
				DateTime.fromDateUnsafe(new Date(Date.UTC(date.year, date.month - 1, date.day))),
			)
		: null;

const staffPage = (host: Parameters<typeof anilistRequest>[0], externalId: string, page: number) =>
	Effect.gen(function* () {
		const id = yield* numericExternalId(externalId, "AniList staff");
		const { Staff: staff } = yield* anilistRequest(host, anilistQueries.staffDetails, { id, page });
		if (!staff) {
			return yield* new MediaSandboxError({ message: "AniList returned no staff data" });
		}
		const characterMedia = yield* anilistConnection(
			"character media",
			staff.characterMedia,
			staff.characterMedia?.edges,
		);
		const staffMedia = yield* anilistConnection(
			"staff media",
			staff.staffMedia,
			staff.staffMedia?.edges,
		);
		const voiced = characterMedia.items.flatMap(({ node, characters }) => {
			const names = (characters ?? []).flatMap((character) => {
				const name = stringValue(character?.name?.full);
				return name ? [name] : [];
			});
			return (names.length ? names : [null]).map((character) => ({
				node,
				properties: {
					...creditRoleProperties({ code: "voice_actor" }),
					...(character === null ? {} : { character }),
				},
			}));
		});
		const credited = staffMedia.items.map(({ node, staffRole }) => ({
			node,
			properties: creditRoleProperties(staffRole === null ? null : { name: staffRole }),
		}));
		return {
			id,
			staff,
			inventory: anilistInventory(
				[...voiced, ...credited],
				characterMedia.hasNextPage || staffMedia.hasNextPage,
				page,
			),
		};
	});

export const related = defineProviderOperation("related", (input, host) =>
	anilistRelated("person", input, (page) =>
		staffPage(host, input.externalId, page).pipe(Effect.map(({ inventory }) => inventory)),
	),
);

export const details = defineProviderOperation("details", (input, host) =>
	Effect.gen(function* () {
		const { id, staff, inventory } = yield* staffPage(host, input.externalId, 1);
		const name = stringValue(staff.name?.full);
		if (!name) {
			return yield* new MediaSandboxError({ message: "AniList staff data is missing name" });
		}
		return {
			name,
			relatedEntityGroups: anilistInventoryGroups("person", inventory),
			properties: {
				alternateNames: [],
				gender: stringValue(staff.gender),
				birthPlace: stringValue(staff.homeTown),
				sourceUrl: `https://anilist.co/staff/${id}`,
				birthDate: formatFuzzyDate(staff.dateOfBirth),
				deathDate: formatFuzzyDate(staff.dateOfDeath),
				images: remoteImages([staff.image?.large, "profile"]),
				description: yield* normalizeAnilistDescription(staff.description, "https://anilist.co"),
			},
		};
	}),
);
