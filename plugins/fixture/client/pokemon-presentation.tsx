import type { ManagedAssetLocator } from "@ryot-io/plugin-client-sdk";
import {
	defineEntityPresentation,
	type EntityPresentationComponentProps,
	type EntityPresentationPrepare,
	type EntityReference,
	PluginLink,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import { ManagedAssetProvider, useMessages } from "@ryot-io/plugin-client-sdk/react";
import { Result } from "@ryot-io/plugin-kit/effect";
import { Button } from "@ryot-io/plugin-ui-sdk";
import { fieldSyncState, isTitleProvisional, SyncPip } from "@ryot-io/plugin-ui-sdk/sync";
import { useState } from "react";

import {
	pokemonPresentationSource,
	type PokemonPresentationSourceData,
} from "../shared/entity-presentations";
import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";
import PokemonTypes from "./entries/pokemon-types";
import { PokemonArtwork, PokemonDetails } from "./pokemon-display";

export type PokemonPresentationViewData = {
	readonly name: string;
	readonly batchAssets: readonly ManagedAssetLocator[];
	readonly types: PokemonPresentationSourceData["presentationTypes"];
	readonly height: PokemonPresentationSourceData["presentationHeight"];
	readonly weight: PokemonPresentationSourceData["presentationWeight"];
	readonly artwork: PokemonPresentationSourceData["presentationArtwork"];
	readonly abilities: PokemonPresentationSourceData["presentationAbilities"];
};

const buildPokemonPresentations = (
	references: readonly EntityReference[],
	sources: readonly PokemonPresentationSourceData[],
) => {
	const byId = new Map(sources.map((source) => [source.presentationId, source]));
	return Result.map(
		Result.all(
			references.map((reference) => {
				const source = byId.get(reference.entityId);
				return source === undefined
					? Result.fail(
							new Error(`Missing Pokemon presentation source for '${reference.entityId}'`),
						)
					: Result.succeed(source);
			}),
		),
		(rows) => {
			const batchAssets = [
				...new Map(
					rows
						.map(({ presentationArtwork }) => presentationArtwork)
						.filter(
							(asset): asset is ManagedAssetLocator => asset !== null && asset.type !== "remote",
						)
						.map((asset) => [`${asset.type}:${asset.key}`, asset]),
				).values(),
			];
			return Object.fromEntries(
				rows.map((source) => [
					source.presentationId,
					{
						batchAssets,
						name: source.presentationName,
						types: source.presentationTypes,
						height: source.presentationHeight,
						weight: source.presentationWeight,
						artwork: source.presentationArtwork,
						abilities: source.presentationAbilities,
					},
				]),
			);
		},
	);
};

export const preparePokemonPresentations: EntityPresentationPrepare<
	PokemonPresentationViewData
> = ({ sources, references }) => {
	const source = pokemonPresentationSource();
	return Result.flatMap(
		Result.all(references.map((reference) => source.decode(sources.get(reference.entityId)))),
		(rows) => buildPokemonPresentations(references, rows),
	);
};

const PokemonExpandedDetails = ({
	data,
	layout,
	entityId,
}: {
	readonly entityId: string;
	readonly layout: "row" | "card";
	readonly data: PokemonPresentationViewData;
}) => {
	const text = useMessages(PLUGIN_PACKAGE_ID, catalogMessage);
	const [expanded, setExpanded] = useState(false);
	const detailsId = `pokemon-${layout}-${entityId}-details`;
	return (
		<div className="grid gap-2">
			<Button
				type="button"
				variant="secondary"
				aria-expanded={expanded}
				aria-controls={detailsId}
				onClick={() => setExpanded((value) => !value)}
				className="justify-self-start px-3 py-1.5 text-body"
			>
				{expanded
					? text("pokemon-presentation.hide-details")
					: text("pokemon-presentation.show-details")}
			</Button>
			{expanded && (
				<div id={detailsId} className="rounded-lg bg-surface-2 p-3 text-text">
					<PokemonDetails height={data.height} weight={data.weight} abilities={data.abilities} />
				</div>
			)}
		</div>
	);
};

export const PokemonCard = ({
	data,
	reference,
	viewContext,
}: EntityPresentationComponentProps<PokemonPresentationViewData>) => {
	const { compact } = useRyotViewport();
	return (
		<ManagedAssetProvider assets={data.batchAssets}>
			<article
				data-layout="card"
				data-compact={compact}
				data-entity-id={reference.entityId}
				data-view-context={JSON.stringify(viewContext)}
				className={`grid min-w-0 gap-3 ${compact ? "py-3" : "py-4"}`}
			>
				<PokemonArtwork
					name={data.name}
					className="aspect-square w-full"
					asset={data.artwork ?? undefined}
					state={fieldSyncState(data.artwork, reference)}
				/>
				<span className="flex min-w-0 items-baseline gap-1.5">
					<PluginLink to={{ kind: "entity", entityId: reference.entityId }}>
						<span className="font-display text-heading font-semibold text-text">{data.name}</span>
					</PluginLink>
					{isTitleProvisional(reference) && <SyncPip reason="translating" />}
				</span>
				<PokemonTypes name={data.name} types={data.types ?? []} />
				<PokemonExpandedDetails data={data} layout="card" entityId={reference.entityId} />
			</article>
		</ManagedAssetProvider>
	);
};

export const PokemonRow = ({
	data,
	reference,
	viewContext,
}: EntityPresentationComponentProps<PokemonPresentationViewData>) => {
	const { compact } = useRyotViewport();
	return (
		<ManagedAssetProvider assets={data.batchAssets}>
			<article
				data-layout="row"
				data-compact={compact}
				data-entity-id={reference.entityId}
				data-view-context={JSON.stringify(viewContext)}
				className={`flex min-w-0 flex-wrap gap-3 border-b border-border py-3 ${compact ? "items-start" : "items-center"}`}
			>
				<PokemonArtwork
					name={data.name}
					asset={data.artwork ?? undefined}
					state={fieldSyncState(data.artwork, reference)}
					className={compact ? "size-14 shrink-0" : "size-16 shrink-0"}
				/>
				<div className="grid min-w-40 flex-1 gap-2">
					<span className="flex min-w-0 items-baseline gap-1.5">
						<PluginLink to={{ kind: "entity", entityId: reference.entityId }}>
							<span className="font-semibold text-text">{data.name}</span>
						</PluginLink>
						{isTitleProvisional(reference) && <SyncPip reason="translating" />}
					</span>
					<PokemonTypes name={data.name} types={data.types ?? []} />
				</div>
				<div className="w-full min-w-0">
					<PokemonExpandedDetails data={data} layout="row" entityId={reference.entityId} />
				</div>
			</article>
		</ManagedAssetProvider>
	);
};

export const pokemonCardPresentation = defineEntityPresentation({
	component: PokemonCard,
	prepare: preparePokemonPresentations,
});

export const pokemonRowPresentation = defineEntityPresentation({
	component: PokemonRow,
	prepare: preparePokemonPresentations,
});
