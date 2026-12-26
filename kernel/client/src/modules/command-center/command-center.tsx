import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyot, useRyotQuery, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { displayValueText } from "@ryot-io/plugin-ui-sdk/table";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import {
	type LibrarySearchViewRecord,
	librarySearchViewsRecipe,
} from "@ryot-io/ryotql-recipes/saved-view-records";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { Effect, Result } from "effect";
import { useEffect, useMemo, useRef, useState } from "react";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";
import { useTrackUsage } from "#/modules/analytics/usage";
import { arrangementQuery } from "#/modules/applications/service";
import { CommandCenterDialog } from "#/modules/command-center/command-center-dialog";
import {
	activeDestinations,
	ALL_FILTER,
	type CommandOption,
	type CommandResults,
	commandResults,
	destinationOptions,
	everyDestination,
	idleGroups,
	loggedOptions,
	logOptions,
	scopeCoverage,
	withinScope,
} from "#/modules/command-center/model";
import { type RecentDestination, recordRecent } from "#/modules/command-center/recents";
import { dailyActions } from "#/modules/home/daily-actions";
import { recentMomentsQuery } from "#/modules/home/journal-service";
import { type LibraryCommit, runLibrarySearch } from "#/modules/library-search/search";
import { type LibraryView, libraryViews } from "#/modules/library-search/views";
import { LibraryAdd, useLibraryDestinations } from "#/modules/provider-add/library";
import { ClientStorage } from "#/persistence/storage";
import type { ClientRuntime } from "#/runtime";

const RECORD_QUERY_LIMIT = 120;

type LibraryRecordsState =
	| { readonly status: "failed" | "pending" }
	| { readonly status: "ready"; readonly records: readonly LibrarySearchViewRecord[] };

type CommandCenterProps = {
	readonly open: boolean;
	readonly scope: ApiScope;
	readonly onClose: () => void;
	readonly onSignOut: () => void;
	readonly runtime: ClientRuntime;
	readonly catalog: PluginClientCatalog;
	readonly onAsk: (text: string) => void;
	readonly onNavigate: (href: string) => void;
};

const recentOption = (recent: RecentDestination): CommandOption => ({
	...recent,
	description: recent.group,
	id: `recent:${recent.href}`,
});

export function CommandCenter(props: CommandCenterProps) {
	const { open, scope, runtime, catalog } = props;
	const t = useT();
	const formatters = useFormatters();
	const ryot = useRyot();
	const schedule = useRyotSchedule();
	const arrangement = useRyotQuery(arrangementQuery);
	const addTypes = useLibraryDestinations(open);
	const journal = useRyotQuery(recentMomentsQuery, open);
	const [adding, setAdding] = useState(false);
	const [query, setQuery] = useState("");
	const [attempt, setAttempt] = useState(0);
	const [everywhere, setEverywhere] = useState(false);
	const [filter, setFilter] = useState(ALL_FILTER);
	const [recordsState, setRecordsState] = useState<LibraryRecordsState>({ status: "pending" });
	const [recents, setRecents] = useState<readonly RecentDestination[]>([]);
	const [commit, setCommit] = useState<
		| undefined
		| {
				readonly everywhere: boolean;
				readonly library: LibraryCommit;
				readonly views: readonly LibraryView[];
		  }
	>(undefined);
	const trimmed = query.trim();
	const request = useMemo(() => ({ attempt, query: trimmed }), [trimmed, attempt]);
	const arranged = arrangement.data;
	const active = useMemo(
		() => (arranged === undefined ? [] : activeDestinations(arranged)),
		[arranged],
	);
	const coverage = useMemo(() => scopeCoverage(active), [active]);
	const views = useMemo(
		() =>
			arranged === undefined || recordsState.status !== "ready"
				? undefined
				: libraryViews(recordsState.records, t, {
						plugins: catalog,
						destinations: arranged.catalog,
					}),
		[arranged, recordsState, catalog, t],
	);
	const ordinaryViews = useMemo(
		() => views?.filter((view) => withinScope(view.scope, coverage)),
		[views, coverage],
	);
	const widens =
		arranged !== undefined &&
		(active.length < arranged.catalog.length ||
			(views !== undefined && ordinaryViews !== undefined && ordinaryViews.length < views.length));
	const searchEverywhere = everywhere && widens;
	const arrangementFailed = arranged === undefined && arrangement.isError;
	const libraryFailed = recordsState.status === "failed" || arrangementFailed;
	const scopedViews = searchEverywhere ? views : ordinaryViews;
	const availableViews = libraryFailed ? [] : scopedViews;
	const [searchViews, setSearchViews] = useState(availableViews);
	if (!jsonValueEquals(searchViews, availableViews)) {
		setSearchViews(availableViews);
	}
	const destinations = useMemo(() => destinationOptions({ t, destinations: active }), [active, t]);
	const pages = useMemo(
		() =>
			searchEverywhere
				? destinationOptions({ t, destinations: everyDestination(arranged) })
				: destinations,
		[searchEverywhere, arranged, destinations, t],
	);

	useEffect(() => {
		if (!open || recordsState.status !== "pending") {
			return undefined;
		}
		return schedule.run(
			ryot.data
				.query(librarySearchViewsRecipe, {})
				.pipe(
					Effect.match({
						onFailure: () => setRecordsState({ status: "failed" }),
						onSuccess: (records) => setRecordsState({ status: "ready", records: records.items }),
					}),
				),
			() => undefined,
		);
	}, [open, ryot, schedule, recordsState.status]);
	useEffect(() => {
		if (!open) {
			return undefined;
		}
		const fiber = runtime.runFork(
			Effect.flatMap(ClientStorage, (storage) => storage.getRecentDestinations(scope)).pipe(
				Effect.tap((stored) => Effect.sync(() => setRecents(stored))),
			),
		);
		return () => {
			fiber.interruptUnsafe();
		};
	}, [open, runtime, scope]);
	useEffect(() => {
		if (!open || request.query === "" || searchViews === undefined) {
			return undefined;
		}
		const searchRecords =
			request.query.length > RECORD_QUERY_LIMIT
				? Effect.succeed([])
				: bindAuthenticatedGroup(runtime.runSync(AuthenticatedApi), "applications")(
						scope,
						(group) =>
							group.searchTrackers({
								query: {
									search: request.query,
									...(searchEverywhere ? { everywhere: "true" as const } : {}),
								},
							}),
					).pipe(Effect.map(({ matches }) => matches));
		return schedule.run(
			runLibrarySearch({
				searchRecords,
				views: searchViews,
				query: request.query,
				execute: (execution) => ryot.data.execute(execution, Result.succeed),
				onCommit: (library) =>
					setCommit({ library, views: searchViews, everywhere: searchEverywhere }),
			}),
			() => undefined,
		);
	}, [open, ryot, runtime, scope, schedule, request, searchViews, searchEverywhere]);

	const shown = commit?.library;
	const fresh =
		shown?.query === trimmed &&
		commit?.views === searchViews &&
		commit?.everywhere === searchEverywhere;
	const idle = useMemo(
		(): CommandResults => ({
			failed: [],
			filters: [],
			empty: false,
			filter: ALL_FILTER,
			groups: idleGroups({
				t,
				destinations,
				logged: loggedOptions(t, journal.data ?? []),
				log: arranged === undefined ? [] : logOptions(t, dailyActions(arranged)),
				recents: recents.filter((recent) => withinScope(recent.scope, coverage)).map(recentOption),
			}),
		}),
		[t, recents, arranged, coverage, destinations, journal.data],
	);
	const searching = trimmed !== "";
	const results = useMemo(
		() =>
			searching
				? commandResults({
						t,
						filter,
						destinations: pages,
						displayValue: (value) => displayValueText(t, formatters, value),
						commit: shown ?? { outcomes: [], query: trimmed, complete: false, records: undefined },
					})
				: idle,
		[filter, pages, shown, idle, searching, trimmed, t, formatters],
	);

	const pending = searching && (!fresh || !shown.complete);
	const nothingFound = useRef(false);
	const trackUsage = useTrackUsage();
	useEffect(() => {
		nothingFound.current = !pending && results.empty && results.failed.length === 0;
	}, [pending, results]);
	useEffect(() => {
		if (!open) {
			return undefined;
		}
		trackUsage({ action: "screen", screen: "search" });
		return () => {
			if (nothingFound.current) {
				trackUsage({ action: "search-empty" });
			}
		};
	}, [open, trackUsage]);

	const select = (option: CommandOption) => {
		if (option.action === "sign-out") {
			props.onClose();
			props.onSignOut();
			return;
		}
		const next = recordRecent(recents, {
			href: option.href,
			icon: option.icon,
			label: option.label,
			group: option.group,
			scope: option.scope,
		});
		void runtime.runPromise(
			Effect.flatMap(ClientStorage, (storage) => storage.setRecentDestinations(scope, next)),
		);
		props.onClose();
		props.onNavigate(option.href);
	};

	const reset = () => {
		setAdding(false);
		setQuery("");
		setEverywhere(false);
		setFilter(ALL_FILTER);
		setCommit(undefined);
	};
	const scoped = searchViews?.find((view) => view.id === results.filter)?.settings.subject.schemas;
	const subject = scoped?.length === 1 ? scoped[0] : undefined;
	if (adding && open && addTypes.data?.length) {
		const close = () => {
			reset();
			props.onClose();
		};
		return (
			<LibraryAdd
				onClose={close}
				initialQuery={trimmed}
				destinations={addTypes.data}
				onOpen={(href) => {
					close();
					props.onNavigate(href);
				}}
				onBack={(value) => {
					setQuery(value);
					setAdding(false);
				}}
				initialSchema={
					subject?.owner.kind === "plugin"
						? { slug: subject.slug, owner: subject.owner }
						: undefined
				}
			/>
		);
	}
	return (
		<CommandCenterDialog
			open={open}
			query={query}
			onClosed={reset}
			onSelect={select}
			results={results}
			pending={pending}
			onClose={props.onClose}
			onFilterChange={setFilter}
			stale={searching && !fresh}
			onAdd={addTypes.data?.length ? () => setAdding(true) : undefined}
			ask={searching ? { text: trimmed, onAsk: () => props.onAsk(trimmed) } : undefined}
			onQueryChange={(next) => {
				setQuery(next);
				if (next.trim() === "") {
					setCommit(undefined);
				}
			}}
			failed={[
				...(libraryFailed || addTypes.isError
					? [t(kernelMessage("client.command-center.library"))]
					: []),
				...results.failed,
			]}
			everywhere={
				searching && widens
					? {
							active: searchEverywhere,
							onChange: (next) => {
								setEverywhere(next);
								setFilter(ALL_FILTER);
							},
						}
					: undefined
			}
			onRetry={() => {
				if (addTypes.isError) {
					addTypes.refetch();
				}
				if (!libraryFailed) {
					setAttempt((value) => value + 1);
					return;
				}
				if (arrangementFailed) {
					arrangement.refetch();
				}
				if (recordsState.status === "failed") {
					setRecordsState({ status: "pending" });
				}
			}}
		/>
	);
}
