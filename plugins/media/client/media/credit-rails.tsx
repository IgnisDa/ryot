import { collectManagedAssetLocators, type RyotQuery } from "@ryot-io/plugin-client-sdk/react";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";

import type { MediaCreatorCredit } from "../../shared/creator-recipes";
import type { MediaArtworkAspect } from "../../shared/schema-aspects";
import { useMediaCopy } from "../messages";
import { type MediaCreditLines, mediaCreditLines, MediaCreditsButton } from "./credits";
import type { MediaCursorPage } from "./cursor-page-state";
import { MediaEntityRailSection } from "./entity-rail";

export type MediaCreditRailsOverview<Slug extends string> = {
	readonly [Key in Slug]: {
		readonly items: readonly MediaCreatorCredit[];
		readonly pageInfo: { readonly hasMore: boolean };
	};
};

export type MediaCreditSection<Slug extends string> = {
	readonly slug: Slug;
	readonly title: LocalMessage;
	readonly aspect: MediaArtworkAspect;
	readonly lines?: undefined | MediaCreditLines;
};

export const mediaCreditItems = <Slug extends string>(overview: MediaCreditRailsOverview<Slug>) =>
	Object.values<MediaCreditRailsOverview<Slug>[Slug]>(overview).flatMap(({ items }) => items);

export const mediaCreditRailsAreEmpty = <Slug extends string>(
	overview: MediaCreditRailsOverview<Slug>,
) => mediaCreditItems(overview).length === 0;

export const mediaCreditRailsManagedAssets = <Slug extends string>(
	overview: MediaCreditRailsOverview<Slug>,
) => collectManagedAssetLocators(mediaCreditItems(overview).map((item) => item.image ?? undefined));

export function MediaCreditRails<Slug extends string>(props: {
	readonly entityId: string;
	readonly compact: boolean;
	readonly safeAreaTop: number;
	readonly overview: MediaCreditRailsOverview<Slug>;
	readonly sections: readonly MediaCreditSection<Slug>[];
	readonly creditsQuery: RyotQuery<
		{ readonly target: Slug; readonly entityId: string; readonly after: null | string },
		MediaCursorPage<MediaCreatorCredit>
	>;
}) {
	const copy = useMediaCopy();
	return props.sections.map((section) => {
		const credits = props.overview[section.slug];
		return (
			<MediaEntityRailSection
				key={section.slug}
				title={section.title}
				items={credits.items}
				compact={props.compact}
				aspect={() => section.aspect}
				lines={(credit) => (section.lines ?? mediaCreditLines)(copy, credit)}
				action={
					credits.pageInfo.hasMore ? (
						<MediaCreditsButton<{ readonly target: Slug }>
							kind="all"
							title={section.title}
							lines={section.lines}
							compact={props.compact}
							aspect={section.aspect}
							query={props.creditsQuery}
							safeAreaTop={props.safeAreaTop}
							input={{ target: section.slug, entityId: props.entityId }}
						/>
					) : null
				}
			/>
		);
	});
}
