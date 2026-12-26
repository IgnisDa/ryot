import type { ManagedAssetLocator } from "@ryot-io/plugin-client-sdk";
import {
	defineEntityPresentation,
	deviceTimeZone,
	type EntityPresentationComponentProps,
	type EntityPresentationPrepare,
	type EntityReference,
	PluginLink,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import {
	collectManagedAssetLocators,
	type Formatters,
	ManagedAssetProvider,
	useAssetUrl,
	useFormatters,
} from "@ryot-io/plugin-client-sdk/react";
import { Result } from "@ryot-io/plugin-kit/effect";
import type { TimeZone } from "@ryot-io/plugin-kit/schema";
import { resultCardClass } from "@ryot-io/plugin-ui-sdk";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import {
	EntityArtWell,
	entityArtworkClassName,
	fieldSyncState,
	isTitleProvisional,
	SyncPip,
} from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";

import {
	exercisePresentationSource,
	type ExercisePresentationSourceData,
	type FitnessEntityPresentationData,
	fitnessEntityPresentationSource,
	fitnessPresentationSource,
	type FitnessPresentationSourceData,
} from "../shared/entity-presentations";
import type { ExerciseKind } from "../shared/exercise-kinds";
import { formatValue } from "./measurements/model";
import { useExerciseLabels, useFitnessMessages } from "./messages";

type FitnessPresentationRow =
	FitnessEntityPresentationData | FitnessPresentationSourceData | ExercisePresentationSourceData;

type FitnessPresentationViewData = {
	readonly name: string;
	readonly unit: null | string;
	readonly comment: null | string;
	readonly createdOn: null | string;
	readonly kind: null | ExerciseKind;
	readonly muscles: readonly string[];
	readonly batchAssets: readonly ManagedAssetLocator[];
	readonly image: FitnessPresentationRow["presentationImage"];
	readonly latest: null | { readonly day: string; readonly value: number };
};

const buildFitnessPresentations = (
	formatters: Formatters,
	references: readonly EntityReference[],
	sources: readonly FitnessPresentationRow[],
	timeZone: TimeZone,
) => {
	const byId = new Map(sources.map((source) => [source.presentationId, source]));
	return Result.map(
		Result.all(
			references.map((reference) => {
				const source = byId.get(reference.entityId);
				return source === undefined
					? Result.fail(
							new Error(`Missing fitness presentation source for '${reference.entityId}'`),
						)
					: Result.succeed(source);
			}),
		),
		(rows) => {
			const batchAssets = collectManagedAssetLocators(
				rows.map(({ presentationImage }) => presentationImage ?? undefined),
			);
			return Object.fromEntries(
				rows.map((source) => [
					source.presentationId,
					{
						batchAssets,
						name: source.presentationName,
						kind: source.presentationKind,
						unit: source.presentationUnit,
						image: source.presentationImage,
						comment: source.presentationComment,
						muscles: "muscles" in source ? source.muscles.items.map((muscle) => muscle.name) : [],
						createdOn:
							source.presentationCreatedAt === null
								? null
								: formatDate(formatters, "date", source.presentationCreatedAt, timeZone),
						latest:
							"presentationLatestAt" in source &&
							"presentationLatestValue" in source &&
							typeof source.presentationLatestValue === "number" &&
							typeof source.presentationLatestAt === "string"
								? {
										value: source.presentationLatestValue,
										day: formatDate(formatters, "dayMonth", source.presentationLatestAt, timeZone),
									}
								: null,
					},
				]),
			);
		},
	);
};

export const prepareFitnessPresentations: EntityPresentationPrepare<
	FitnessPresentationViewData
> = ({ sources, context, references, formatters }) => {
	const slug = references[0]?.entitySchemaSlug ?? "";
	const decode: (row: unknown) => Result.Result<FitnessPresentationRow, unknown> =
		slug === "exercise"
			? exercisePresentationSource().decode
			: fitnessPresentationSource(slug).decode;
	return Result.flatMap(
		Result.all(references.map((reference) => decode(sources.get(reference.entityId)))),
		(rows) =>
			buildFitnessPresentations(
				formatters,
				references,
				rows,
				context?.timeZone ?? deviceTimeZone(),
			),
	);
};

function FitnessRow({
	data,
	reference,
}: EntityPresentationComponentProps<FitnessPresentationViewData>) {
	const { compact } = useRyotViewport();
	return <FitnessPresentation data={data} layout="list" compact={compact} reference={reference} />;
}

function FitnessCard({
	data,
	reference,
}: EntityPresentationComponentProps<FitnessPresentationViewData>) {
	const { compact } = useRyotViewport();
	return <FitnessPresentation data={data} layout="grid" compact={compact} reference={reference} />;
}

function FitnessArtwork(props: {
	readonly compact: boolean;
	readonly layout: "grid" | "list";
	readonly reference: EntityReference;
	readonly data: FitnessPresentationViewData;
}) {
	const asset = props.data.image ?? undefined;
	const url = useAssetUrl(asset);
	return (
		<EntityArtWell
			url={url}
			monogram={props.data.name}
			state={fieldSyncState(asset, props.reference)}
			className={clsx("shrink-0", entityArtworkClassName(props.layout, props.compact))}
		/>
	);
}

function FitnessFacts(props: {
	readonly reference: EntityReference;
	readonly data: FitnessPresentationViewData;
}) {
	const text = useFitnessMessages();
	const formatters = useFormatters();
	const labels = useExerciseLabels();
	const { data } = props;
	const latest =
		data.latest &&
		text("client.presentation.latest", {
			day: data.latest.day,
			value: formatValue(formatters, text, data.latest.value, data.unit),
		});
	const lines = [
		formatters.list().format(data.muscles),
		data.kind && labels.kind(data.kind),
		latest ?? data.unit,
		data.createdOn,
		data.comment,
	];
	return (
		<div className="grid min-w-0 gap-1">
			<span className="flex min-w-0 items-baseline gap-1.5">
				<PluginLink className="min-w-0" to={{ kind: "entity", entityId: props.reference.entityId }}>
					<span className="line-clamp-2 min-w-0 text-body font-semibold text-text">
						{props.data.name}
					</span>
				</PluginLink>
				{isTitleProvisional(props.reference) && <SyncPip reason="translating" />}
			</span>
			{lines.map((line) =>
				line ? (
					<span key={line} className="truncate text-label text-text-muted">
						{line}
					</span>
				) : null,
			)}
		</div>
	);
}

function FitnessPresentation(props: {
	readonly compact: boolean;
	readonly layout: "grid" | "list";
	readonly reference: EntityReference;
	readonly data: FitnessPresentationViewData;
}) {
	const text = useFitnessMessages();
	return (
		<ManagedAssetProvider assets={props.data.batchAssets}>
			<article
				data-layout={props.layout}
				data-entity-id={props.reference.entityId}
				className={clsx(
					"min-w-0",
					props.layout === "grid"
						? clsx(resultCardClass, "gap-2")
						: clsx(
								"flex items-center border-b border-border py-2",
								props.compact ? "min-h-28 gap-3" : "min-h-18 gap-3.5",
							),
				)}
			>
				<PluginLink
					to={{ kind: "entity", entityId: props.reference.entityId }}
					aria-label={text("client.presentation.open", { name: props.data.name })}
					className={props.layout === "grid" ? "block min-w-0" : "block shrink-0"}
				>
					<FitnessArtwork
						data={props.data}
						layout={props.layout}
						compact={props.compact}
						reference={props.reference}
					/>
				</PluginLink>
				<div className="min-w-0 flex-1">
					<FitnessFacts data={props.data} reference={props.reference} />
				</div>
			</article>
		</ManagedAssetProvider>
	);
}

const prepareEntity: EntityPresentationPrepare<FitnessPresentationViewData> = ({
	sources,
	context,
	references,
	formatters,
}) =>
	Result.flatMap(
		Result.all(
			references.map((reference) =>
				fitnessEntityPresentationSource(reference.entitySchemaSlug).decode(
					sources.get(reference.entityId),
				),
			),
		),
		(rows) =>
			buildFitnessPresentations(
				formatters,
				references,
				rows,
				context?.timeZone ?? deviceTimeZone(),
			),
	);

export const fitnessEntityCardPresentation = defineEntityPresentation({
	component: FitnessCard,
	prepare: prepareEntity,
});
export const fitnessEntityRowPresentation = defineEntityPresentation({
	component: FitnessRow,
	prepare: prepareEntity,
});

export const fitnessCardPresentation = defineEntityPresentation({
	component: FitnessCard,
	prepare: prepareFitnessPresentations,
	entity: fitnessEntityCardPresentation,
});

export const fitnessRowPresentation = defineEntityPresentation({
	component: FitnessRow,
	prepare: prepareFitnessPresentations,
	entity: fitnessEntityRowPresentation,
});
