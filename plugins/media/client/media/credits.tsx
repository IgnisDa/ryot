import { PluginLink } from "@ryot-app/plugin-client-sdk/plugin";
import {
	AssetArtWell,
	collectManagedAssetLocators,
	createRyotQuery,
	type RyotQuery,
	useFormatters,
} from "@ryot-app/plugin-client-sdk/react";
import type { LocalMessage } from "@ryot-app/plugin-kit/messages";
import type { Recipe } from "@ryot-app/plugin-kit/ryotql";
import type { AuthoredAppSchema, PluginIdentityReference } from "@ryot-app/plugin-kit/schema";
import { fieldSyncState } from "@ryot-app/plugin-ui-sdk/sync";
import clsx from "clsx";
import type { ComponentProps } from "react";

import type { MediaCreatorCredit } from "../../shared/creator-recipes";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { useMediaCopy, useMediaMessages } from "../messages";
import { type MediaCursorPage, mediaCursorPageError } from "./cursor-page-state";
import { MediaCursorPages } from "./cursor-pages";
import { MediaDetailModalButton } from "./detail-modal";
import type { MediaEntityRecipe } from "./detail-queries";
import { type MediaArtworkAspect, mediaAspectClass } from "./entity-presentation";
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

type CreditPageInput<Scope extends object> = Scope & {
	readonly entityId: string;
	readonly after: null | string;
};

export const createMediaCreditsQuery = <
	Scope extends object,
	const Parameters extends AuthoredAppSchema,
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
		{
			entityWatch: ({ data, input }) => ({
				foreground: [input.entityId],
				visible: data?.items.map(({ id }) => id) ?? [],
			}),
		},
	);

export function MediaCreditsButton<Scope extends object>(props: {
	readonly compact: boolean;
	readonly title: LocalMessage;
	readonly safeAreaTop: number;
	readonly label?: LocalMessage;
	readonly aspect: MediaArtworkAspect;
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
						<p className="font-ui font-medium text-sm text-text">{creator.name}</p>
						<p className="font-ui text-xs text-text-muted">
							{mediaUnlinkedRoleLabel(text, creator)}
						</p>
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
						error: (state) => mediaCursorPageError(text, { state, kind: "credits" }),
						loading: { title: text("credits.loading"), detail: text("credits.loading-detail") },
					}}
					renderItems={(items) => (
						<div className="divide-y divide-border">
							{items.map((credit) => (
								<CreditRow key={credit.id} credit={credit} fit={props.fit} aspect={props.aspect} />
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
	readonly fit?: ComponentProps<typeof AssetArtWell>["fit"];
}) {
	const { credit } = props;
	const text = useMediaMessages();
	const formatters = useFormatters();
	const asset = credit.image ?? undefined;
	const lines = {
		roles: mediaCreditRolesLabel({ text, formatters }, credit),
		character: mediaCharacterLabel(text, credit.character ?? null),
		departments: mediaListLabel(formatters, credit.departments ?? null),
	};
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
					className="font-ui font-medium text-sm"
					isInMediaLibrary={credit.isInMediaLibrary}
				/>
				{Object.entries(lines).map(([key, line]) =>
					line === undefined ? null : (
						<p key={key} className="font-ui text-xs text-text-muted">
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
