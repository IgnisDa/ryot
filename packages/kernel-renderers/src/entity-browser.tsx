import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	type AddAction,
	addToCollectionAction,
	BrowserInlineError,
	type BrowserQueryInput,
	type BrowserResultsInput,
	EntityBrowserController,
	EntityBrowserResults,
	libraryBulkAction,
} from "@ryot-io/plugin-client-sdk/browser";
import { usePageContext, usePluginLocation } from "@ryot-io/plugin-client-sdk/plugin";
import {
	createRyotQuery,
	useDisplayText,
	useRyot,
	useRyotQuery,
	useRyotSchedule,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { chosenViewLayout, PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import { Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import type { DescribeResponse, PluginExecutionSource } from "@ryot-io/plugin-kit/ryotql";
import { ResultsSkeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { queryFilterFields } from "@ryot-io/ryotql-recipes/filters";
import {
	decodeEntityBrowserResult,
	decodeSavedViewCount,
	decodeSavedViewIds,
	EntityBrowserPageInput,
	type EntityBrowserResult,
} from "@ryot-io/ryotql-recipes/saved-views";
import { type ComponentProps, type ReactNode, useState } from "react";

export type EntityBrowserResultsRenderer = (
	input: BrowserResultsInput<EntityBrowserResult>,
) => ReactNode;

type BrowserViewInput = Pick<typeof EntityBrowserPageInput.Type, "view" | "target" | "settings">;

type ControllerProps = ComponentProps<typeof EntityBrowserController<EntityBrowserResult, Error>>;

const controlsQuery = createRyotQuery<
	Pick<BrowserViewInput, "target" | "settings">,
	typeof DescribeResponse.Type
>(({ input, client }) =>
	client.data.describe({
		kind: "savedView",
		query: input.settings.sourceName,
		reference: input.target.reference,
	}),
);

type EntityBrowserPageProps = {
	readonly add?: AddAction | undefined;
	readonly shareable?: boolean | undefined;
	readonly emptyTitle?: ControllerProps["emptyTitle"];
	readonly renderResults?: undefined | EntityBrowserResultsRenderer;
};

const defaultViewLayout = ({ layouts, defaultLayout }: BrowserViewInput["settings"]) =>
	layouts.includes(defaultLayout) ? defaultLayout : layouts[0];

const EntityBrowserView = ({
	add,
	input,
	controls,
	shareable,
	emptyTitle,
	errorTitle,
	selectable,
	viewContext,
	menuActions,
	renderSummary,
	renderResults,
}: EntityBrowserPageProps & {
	readonly selectable: boolean;
	readonly input: BrowserViewInput;
	readonly errorTitle: ControllerProps["errorTitle"];
	readonly menuActions?: ControllerProps["menuActions"];
	readonly renderSummary?: ControllerProps["renderSummary"];
	readonly viewContext: ComponentProps<typeof EntityBrowserResults>["viewContext"];
	readonly controls: {
		readonly sortChoices: typeof DescribeResponse.Type.sort;
		readonly filterFields: ReturnType<typeof queryFilterFields>;
	};
}) => {
	const ryot = useRyot();
	const schedule = useRyotSchedule();
	const source = (result?: "ids" | "count"): PluginExecutionSource => ({
		query: input.settings.sourceName,
		...(result === undefined ? {} : { result }),
		kind: "savedView",
		reference: input.target.reference,
	});
	const argumentsFor = (searchText: string) =>
		input.settings.controls?.search === undefined
			? {}
			: { [input.settings.controls.search]: searchText };
	const [query] = useState(() =>
		createRyotQuery<BrowserQueryInput, EntityBrowserResult, Error>(
			({ client, input: { filter, cursor, searchText, sortChoice } }) =>
				client.data.execute(
					{
						source: source(),
						arguments: argumentsFor(searchText),
						...(filter === null ? {} : { filter }),
						...(sortChoice === "" ? {} : { sort: sortChoice }),
						pages: {
							[input.settings.sourceName]: {
								limit: input.settings.pageSize,
								...(cursor === null ? {} : { after: cursor }),
							},
						},
					},
					(response) =>
						decodeEntityBrowserResult(response, input.settings.sourceName, input.settings),
				),
			{ cancelOnUnmount: true },
		),
	);
	const t = useT();
	const displayText = useDisplayText();
	const viewName = input.view
		? displayText(input.view.name)
		: t(kernelMessage("renderer.entity-browser.title"));
	const route = input.view?.createRoute;
	const library = input.view?.library;
	const subject = input.settings.subject.schemas[0];
	const schema =
		subject.owner.kind === "plugin" ? { slug: subject.slug, owner: subject.owner } : undefined;
	const { contributors } = usePageContext();
	const { slug: entitySchemaSlug } = subject;
	const libraryActions = contributors.flatMap((plugin) =>
		plugin.kind === "plugin" &&
		subject.owner.kind === "plugin" &&
		plugin.pluginId === subject.owner.pluginId
			? (library?.bulkActions ?? []).map((action) =>
					libraryBulkAction(ryot, { entitySchemaSlug, packageId: plugin.packageId }, action),
				)
			: [],
	);
	const browserAdd = (): AddAction | undefined => {
		if (add) {
			return add;
		}
		const label = t(kernelMessage("common.action.add"));
		if (route) {
			return {
				label,
				searchesOnline: false,
				open: () => ryot.navigation.push({ ...route, search: {}, kind: "plugin-route" }),
			};
		}
		if (!library || !schema) {
			return undefined;
		}
		return {
			label,
			searchesOnline: true,
			open: (initialQuery) =>
				schedule.run(
					ryot.screens
						.pickEntity({ schema, library, ...(initialQuery ? { initialQuery } : {}) })
						.pipe(Effect.ignore),
					() => undefined,
				),
		};
	};
	return (
		<EntityBrowserController
			query={query}
			name={viewName}
			add={browserAdd()}
			emptyTitle={emptyTitle}
			errorTitle={errorTitle}
			menuActions={menuActions}
			renderSummary={renderSummary}
			layouts={input.settings.layouts}
			sortChoices={controls.sortChoices}
			icon={input.view?.icon ?? "library"}
			filterFields={controls.filterFields}
			identityKey={JSON.stringify(viewContext)}
			defaultLayout={defaultViewLayout(input.settings)}
			canSearch={input.settings.controls?.search !== undefined}
			share={shareable ? { kind: "view", reference: input.target.reference } : undefined}
			count={(client, { filter, searchText }) =>
				client.data.execute(
					{
						source: source("count"),
						arguments: argumentsFor(searchText),
						...(filter === null ? {} : { filter }),
					},
					decodeSavedViewCount(input.settings.sourceName),
				)
			}
			renderResults={(results) =>
				renderResults?.(results) ?? (
					<EntityBrowserResults
						items={results.items}
						layout={results.layout}
						settled={results.settled}
						sorting={results.sorting}
						viewContext={viewContext}
						selection={results.selection}
						columns={input.settings.tableColumns}
					/>
				)
			}
			selection={
				selectable
					? {
							actions: [...libraryActions, addToCollectionAction(ryot)],
							readIds: (client, { after, filter, searchText }) =>
								client.data.execute(
									{
										source: source("ids"),
										arguments: argumentsFor(searchText),
										...(filter === null ? {} : { filter }),
										pages: { [input.settings.sourceName]: after === undefined ? {} : { after } },
									},
									decodeSavedViewIds(input.settings.sourceName),
								),
						}
					: undefined
			}
		/>
	);
};

const BrowseDefinitions = ({
	add,
	input,
	shareable,
	emptyTitle,
	renderResults,
}: EntityBrowserPageProps & { readonly input: typeof EntityBrowserPageInput.Type }) => {
	const t = useT();
	const { search } = usePluginLocation();
	const controls = useRyotQuery(controlsQuery, { target: input.target, settings: input.settings });
	const errorTitle = t(kernelMessage("renderer.entity-browser.load-failed"));
	if (controls.data === undefined) {
		return (
			<PluginScreenFrame
				meta={<div className="h-10" />}
				title={input.view ? input.view.name : kernelMessage("renderer.entity-browser.title")}
			>
				{controls.isError ? (
					<BrowserInlineError title={errorTitle} onRetry={controls.refetch} />
				) : (
					<ResultsSkeleton
						label={t(kernelMessage("common.status.loading"))}
						layout={chosenViewLayout(
							search,
							input.settings.layouts,
							defaultViewLayout(input.settings),
						)}
					/>
				)}
			</PluginScreenFrame>
		);
	}
	return (
		<EntityBrowserView
			add={add}
			selectable
			input={input}
			shareable={shareable}
			emptyTitle={emptyTitle}
			errorTitle={errorTitle}
			renderResults={renderResults}
			key={JSON.stringify(controls.data)}
			viewContext={{ savedView: input.target.reference }}
			controls={{
				sortChoices: controls.data.sort,
				filterFields: queryFilterFields(controls.data.filter),
			}}
		/>
	);
};

export default function EntityBrowserPage({
	add,
	emptyTitle,
	renderResults,
	shareable = true,
}: EntityBrowserPageProps = {}) {
	const t = useT();
	const page = Schema.decodeUnknownResult(EntityBrowserPageInput)(usePageContext());
	return Result.isFailure(page) ? (
		<PluginScreenFrame title={kernelMessage("renderer.entity-browser.title")}>
			<StatusMessage tone="error">{t(kernelMessage("renderer.view.invalid"))}</StatusMessage>
		</PluginScreenFrame>
	) : (
		<BrowseDefinitions
			add={add}
			input={page.success}
			shareable={shareable}
			emptyTitle={emptyTitle}
			renderResults={renderResults}
		/>
	);
}
