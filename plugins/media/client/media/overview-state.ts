import type { Formatters, RyotQueryResult } from "@ryot-io/plugin-client-sdk/react";
import { collectManagedAssetLocators } from "@ryot-io/plugin-client-sdk/react";

import type { MediaCreatorCredit } from "../../shared/creator-recipes";
import type { CreditRoleCode, UnlinkedCreator } from "../../shared/credit-roles";
import type { MediaOverviewRows, MediaUnlinkedCreatorsOverview } from "../../shared/media-recipes";
import type { MediaCopy, MediaText } from "../messages";
import { classifyRyotQueryResult, type MappedRyotQueryState } from "./query-state";

export type MediaCreditPerson = MediaCreatorCredit;

export type MediaUnlinkedCreator = UnlinkedCreator;

export type MediaCompany = MediaOverviewRows["companies"]["items"][number];

export type MediaRecommendation = MediaOverviewRows["recommendations"]["items"][number];

export const mediaUnlinkedCreators = (overview: MediaUnlinkedCreatorsOverview) =>
	overview.creators?.unlinkedCreators ?? [];

export type MediaOverviewState<Overview> = MappedRyotQueryState<{
	readonly status: "ready";
	readonly overview: Overview;
}>;

export const mapMediaOverview = <Overview>(
	result: RyotQueryResult<Overview>,
): MediaOverviewState<Overview> => {
	const state = classifyRyotQueryResult(result);
	return state.status === "ready" ? { status: "ready", overview: state.value } : state;
};

export const mediaPersonAsset = (person: MediaCreditPerson) => person.image ?? undefined;

export const mediaCompanyAsset = (company: MediaCompany) => company.image ?? undefined;

export const mediaCreditAssets = (credits: {
	readonly companies: { readonly items: readonly MediaCompany[] };
	readonly people: { readonly items: readonly MediaCreditPerson[] };
}) => [
	...credits.people.items.map(mediaPersonAsset),
	...credits.companies.items.map(mediaCompanyAsset),
];

export const mediaOverviewAssets = (overview: MediaOverviewRows) => [
	...mediaCreditAssets(overview),
	...overview.recommendations.items.map((recommendation) => recommendation.image ?? undefined),
];

export const mediaOverviewManagedAssets = (overview: MediaOverviewRows) =>
	collectManagedAssetLocators(mediaOverviewAssets(overview));

export const mediaListLabel = (formatters: Formatters, values: null | readonly string[]) =>
	values === null || values.length === 0
		? undefined
		: formatters.list({ type: "conjunction" }).format(values);

const ACTING_ROLES: readonly string[] = ["Actor", "actor", "voice_actor"];

/** One line for what someone did: a character says they acted, and a department only stands in for a missing role. */
export const mediaCreditRoleLine = (
	copy: Pick<MediaCopy, "text" | "formatters">,
	credit: {
		readonly roles: null | readonly string[];
		readonly character?: null | string | undefined;
		readonly roleCodes: null | readonly CreditRoleCode[];
		readonly departments?: null | undefined | readonly string[];
	},
	/** Roles the page around the credit already says. */
	implied: readonly CreditRoleCode[] = [],
) => {
	const character = mediaCharacterLabel(copy.text, credit.character ?? null);
	const told: ReadonlySet<string> = new Set([
		...implied,
		...(character === undefined ? [] : ACTING_ROLES),
	]);
	const roleCodes = (credit.roleCodes ?? []).filter((role) => !told.has(role));
	const roles = (credit.roles ?? []).filter((role) => !told.has(role));
	const named = [
		...(character === undefined ? [] : [character]),
		...roleCodes.map((role) => copy.text("credits.role", { role })),
		...roles,
	];
	const hasRole = (credit.roles?.length ?? 0) + (credit.roleCodes?.length ?? 0) > 0;
	return mediaListLabel(
		copy.formatters,
		named.length === 0 && !hasRole ? (credit.departments ?? null) : named,
	);
};

export const mediaUnlinkedRoleLabel = (text: MediaText, creator: MediaUnlinkedCreator) =>
	creator.roleCode === undefined ? creator.role : text("credits.role", { role: creator.roleCode });

export const mediaUnlinkedCreatorKey = (creator: MediaUnlinkedCreator) =>
	`${creator.roleCode ?? creator.role ?? ""}:${creator.name}`;

export const mediaCharacterLabel = (text: MediaText, character: null | string) =>
	character === null || character === "" ? undefined : text("credits.character", { character });

export const mediaUnlinkedCredits = (unlinked: readonly MediaUnlinkedCreator[]) => ({
	people: unlinked.filter(({ roleCode }) => roleCode !== "publisher"),
	companies: unlinked.filter(({ roleCode }) => roleCode === "publisher"),
});

export const mediaRelationsAreEmpty = (
	overview: MediaOverviewRows,
	unlinked: readonly MediaUnlinkedCreator[] = [],
) =>
	unlinked.length === 0 &&
	overview.people.items.length === 0 &&
	overview.companies.items.length === 0 &&
	overview.recommendations.items.length === 0;
