import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import {
	AssetArtWell,
	collectManagedAssetLocators,
	createRyotQuery,
	type RyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import type { Recipe } from "@ryot-io/plugin-kit/ryotql";
import type { AuthoredPropertySchema, PluginIdentityReference } from "@ryot-io/plugin-kit/schema";
import { fieldSyncState } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import type { ComponentProps } from "react";

import type { MediaCreatorCredit } from "../../shared/creator-recipes";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import type { MediaArtworkAspect } from "../../shared/schema-aspects";
import { type MediaCopy, useMediaCopy } from "../messages";
import { type MediaCursorPage, mediaCursorPageError } from "./cursor-page-state";
import { MediaCursorPages } from "./cursor-pages";
import { MediaDetailModalButton } from "./detail-modal";
import type { MediaEntityRecipe } from "./detail-queries";
import { mediaAspectClass } from "./entity-presentation";
import { watchEntityItems } from "./entity-watch";
import { MediaLibraryTitle } from "./library-title";
import type { MediaCreditCopy } from "./overview";
import {
	mediaCharacterLabel,
	mediaCreditRolesLabel,
	mediaListLabel,
	type MediaUnlinkedCreator,
	mediaUnlinkedCreatorKey,
	mediaUnlinkedCredits,
	mediaUnlinkedRoleLabel,
} from "./overview-state";

export type MediaCreditsRecipe = MediaEntityRecipe<MediaCursorPage<MediaCreatorCredit>>;

/** The lines below a credited title or name; an absent line is left out. */
export type MediaCreditLines = (
	copy: MediaCopy,
	credit: MediaCreatorCredit,
) => readonly (string | undefined)[];

export const mediaCreditLines: MediaCreditLines = (copy, credit) => [
	mediaCreditRolesLabel(copy, credit),
	mediaCharacterLabel(copy.text, credit.character ?? null),
	mediaListLabel(copy.formatters, credit.departments ?? null),
];

type CreditPageInput<Scope extends object> = Scope & {
	readonly entityId: string;
	readonly after: null | string;
};

export const createMediaCreditsQuery = <
	Scope extends object,
	const Parameters extends AuthoredPropertySchema,
>(
	recipe: (input: {
		readonly reference: PluginIdentityReference;
	}) => Recipe<MediaCursorPage<MediaCreatorCredit>, Parameters>,
	arguments_: (
		input: CreditPageInput<Scope>,
	) => Recipe.Arguments<Recipe<MediaCursorPage<MediaCreatorCredit>, Parameters>>,
	queryName: string,
) =>
	createRyotQuery<CreditPageInput<Scope>, MediaCursorPage<MediaCreatorCredit>>(
		({ input, client }) =>
			client.data.query(
				recipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
				arguments_(input),
				{ pages: { [queryName]: { limit: 30, after: input.after ?? undefined } } },
			),
		{ entityWatch: watchEntityItems },
	);

export function MediaCreditsButton<Scope extends object>(props: {
	readonly compact: boolean;
	readonly title: LocalMessage;
	readonly safeAreaTop: number;
	readonly label?: LocalMessage;
	readonly aspect: MediaArtworkAspect;
	readonly lines?: undefined | MediaCreditLines;
	readonly kind?: "all" | "people" | "companies";
	readonly input: Scope & { readonly entityId: string };
	readonly fit?: ComponentProps<typeof AssetArtWell>["fit"];
	readonly unlinked?: undefined | readonly MediaUnlinkedCreator[];
	readonly query: RyotQuery<CreditPageInput<NoInfer<Scope>>, MediaCursorPage<MediaCreatorCredit>>;
}) {
	const { text, local } = useMediaCopy();
	return (
		<MediaDetailModalButton
			compact={props.compact}
			title={local(props.title)}
			safeAreaTop={props.safeAreaTop}
			closeLabel={text("credits.close")}
			triggerLabel={
				props.label === undefined
					? text("credits.view-all", { kind: props.kind ?? "all" })
					: local(props.label)
			}
		>
			<div className="flex flex-col gap-3">
				{props.unlinked?.map((creator) => (
					<div className="py-3" key={mediaUnlinkedCreatorKey(creator)}>
						<p className="font-medium text-body text-text">{creator.name}</p>
						<p className="text-label text-text-muted">{mediaUnlinkedRoleLabel(text, creator)}</p>
					</div>
				))}
				<MediaCursorPages
					query={props.query}
					input={props.input}
					getPageInput={(input, after) => ({ ...input, after })}
					assets={(items) =>
						collectManagedAssetLocators(items.map((item) => item.image ?? undefined))
					}
					copy={{
						empty: text("credits.empty"),
						loading: { title: text("credits.loading") },
						error: mediaCursorPageError(text, "credits"),
					}}
					renderItems={(items) => (
						<div className="divide-y divide-border">
							{items.map((credit) => (
								<CreditRow
									fit={props.fit}
									key={credit.id}
									credit={credit}
									lines={props.lines}
									aspect={props.aspect}
								/>
							))}
						</div>
					)}
				/>
			</div>
		</MediaDetailModalButton>
	);
}

function CreditRow(props: {
	readonly credit: MediaCreatorCredit;
	readonly aspect: MediaArtworkAspect;
	readonly lines?: undefined | MediaCreditLines;
	readonly fit?: ComponentProps<typeof AssetArtWell>["fit"];
}) {
	const { credit } = props;
	const copy = useMediaCopy();
	const { text } = copy;
	const asset = credit.image ?? undefined;
	return (
		<PluginLink
			to={{ kind: "entity", entityId: credit.id }}
			aria-label={text("common.open-named", { name: credit.name })}
			aria-description={credit.isInMediaLibrary ? text("library.in-library") : undefined}
			className="flex items-center gap-3 rounded-lg py-3 focus-visible:outline-2 focus-visible:outline-accent"
		>
			<AssetArtWell
				asset={asset}
				fit={props.fit}
				monogram={credit.name}
				state={fieldSyncState(asset, credit)}
				className={clsx("w-12 shrink-0", mediaAspectClass(props.aspect))}
			/>
			<div className="flex min-w-0 flex-col gap-1">
				<MediaLibraryTitle
					name={credit.name}
					className="font-medium text-body"
					isInMediaLibrary={credit.isInMediaLibrary}
				/>
				{(props.lines ?? mediaCreditLines)(copy, credit).map((line) =>
					line === undefined ? null : (
						<p key={line} className="text-label text-text-muted">
							{line}
						</p>
					),
				)}
			</div>
		</PluginLink>
	);
}

export const defineMediaCreditActions = (recipes: {
	readonly peopleRecipe: MediaCreditsRecipe;
	readonly companiesRecipe: MediaCreditsRecipe;
}) => {
	const peopleQuery = createMediaCreditsQuery(
		recipes.peopleRecipe,
		({ entityId }) => ({ entityId }),
		"people",
	);
	const companiesQuery = createMediaCreditsQuery(
		recipes.companiesRecipe,
		({ entityId }) => ({ entityId }),
		"companies",
	);
	return (input: {
		readonly compact: boolean;
		readonly entityId: string;
		readonly safeAreaTop: number;
		readonly copy: MediaCreditCopy;
		readonly unlinked?: undefined | readonly MediaUnlinkedCreator[];
	}) => {
		const unlinked =
			input.unlinked === undefined ? undefined : mediaUnlinkedCredits(input.unlinked);
		return {
			peopleAction: (
				<MediaCreditsButton
					kind="people"
					aspect="square"
					query={peopleQuery}
					compact={input.compact}
					title={input.copy.people}
					unlinked={unlinked?.people}
					safeAreaTop={input.safeAreaTop}
					input={{ entityId: input.entityId }}
				/>
			),
			companiesAction: (
				<MediaCreditsButton
					fit="contain"
					aspect="square"
					kind="companies"
					query={companiesQuery}
					compact={input.compact}
					title={input.copy.companies}
					unlinked={unlinked?.companies}
					safeAreaTop={input.safeAreaTop}
					input={{ entityId: input.entityId }}
				/>
			),
		};
	};
};
