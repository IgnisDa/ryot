import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import { collectManagedAssetLocators } from "@ryot-io/plugin-client-sdk/react";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import type { SelectedQuery } from "@ryot-io/plugin-kit/ryotql";
import type { EntityArtworkShape } from "@ryot-io/plugin-kit/schema";

import type { mediaGroupsQuery, MediaOverviewRows } from "../../shared/media-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import { useMediaCopy } from "../messages";
import { MediaEntityRailSection } from "./entity-rail";
import {
	mediaOverviewAssets,
	mediaRelationsAreEmpty,
	type MediaUnlinkedCreator,
} from "./overview-state";

export type MediaGroupOverview = MediaOverviewRows & { readonly groups?: undefined | MediaGroups };

type MediaGroup = MediaGroups["items"][number];

type MediaGroups = SelectedQuerySuccess<ReturnType<typeof mediaGroupsQuery>>;

type SelectedQuerySuccess<Query> = Query extends SelectedQuery<infer Success> ? Success : never;

export const mediaGroupMembers = (overview: MediaGroupOverview) =>
	(overview.groups?.items ?? []).flatMap((group) => group.members.items);

export const mediaGroupOverviewManagedAssets = (overview: MediaGroupOverview) =>
	collectManagedAssetLocators([
		...mediaOverviewAssets(overview),
		...mediaGroupMembers(overview).map((member) => member.image ?? undefined),
	]);

export const mediaGroupOverviewIsEmpty = (
	overview: MediaGroupOverview,
	unlinked: readonly MediaUnlinkedCreator[] = [],
) => mediaRelationsAreEmpty(overview, unlinked) && mediaGroupMembers(overview).length === 0;

export function MediaPartOfSections(props: {
	readonly compact: boolean;
	readonly actionLabel: LocalMessage;
	readonly aspect: EntityArtworkShape;
	readonly groups: readonly MediaGroup[];
}) {
	const { local } = useMediaCopy();
	return props.groups.map((group) => (
		<MediaEntityRailSection
			key={group.id}
			compact={props.compact}
			items={group.members.items}
			aspect={() => props.aspect}
			title={catalogMessage("group.part-of", { name: group.name })}
			action={
				<PluginLink
					to={{ kind: "entity", entityId: group.id }}
					className="touch-target relative font-medium text-label text-accent-text"
				>
					{local(props.actionLabel)}
				</PluginLink>
			}
		/>
	));
}
