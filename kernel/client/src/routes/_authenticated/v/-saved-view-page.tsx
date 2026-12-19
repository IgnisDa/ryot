import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import {
	sameDeclaration,
	type SavedViewReference,
} from "@ryot-io/contract/modules/plugins/references";
import { EntityBrowserSavedViewSettings } from "@ryot-io/contract/modules/saved-views/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type {
	PickEntityOutcome,
	PluginBridgePickEntityScreen,
	PluginPageSearchUpdate,
} from "@ryot-io/plugin-client-contract";
import { Button } from "@ryot-io/plugin-ui-sdk";
import { useNavigate, useRouteContext, useRouter, useRouterState } from "@tanstack/react-router";
import { Effect, Schema } from "effect";
import { useEffect, useEffectEvent, useRef } from "react";

import { ApplicationsApi } from "#/api/applications";
import { PagesApi } from "#/api/pages";
import type { ApiScope } from "#/api/scope";
import { pagePreferenceChange, preferredPageSearch } from "#/modules/applications/page-preference";
import { useCollectionReviewScreen } from "#/modules/collections/review-screen";
import { useCollectionScreens } from "#/modules/collections/screens";
import { useReportEntityScreen } from "#/modules/content-reports/screens";
import { historyEntry } from "#/modules/navigation/history-entry";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { useClearClientPageDocument, useClientPageDocument } from "#/modules/pages/documents/state";
import { ClientPagePending } from "#/modules/pages/loading";
import { navigatePageSearch } from "#/modules/pages/runtime/page-search";
import { LibraryAdd, useLibraryDestinations } from "#/modules/provider-add/library";
import { useEntityPickerSession } from "#/modules/provider-add/picker-session";
import { useShareScreen } from "#/modules/publishing/share";
import { useReminderScreen } from "#/modules/reminders/screens";

const entityBrowserRendererNames = new Set(["Entity browser", "Collection browser"]);

const entityBrowserSettings = (prepared: PreparedClientPage) => {
	const { renderer, settings } = prepared.context;
	if (renderer.kind !== "kernel" || !entityBrowserRendererNames.has(renderer.name)) {
		return Effect.succeed(null);
	}
	return Schema.decodeUnknownEffect(EntityBrowserSavedViewSettings)(settings);
};

type SavedViewSearch = ReturnType<typeof validateSavedViewSearch>;

const validateSavedViewSearch = (search: Record<string, unknown>) => ({
	add: search.add === true || search.add === "true" ? true : undefined,
	q: typeof search.q === "string" && search.q !== "" ? search.q : undefined,
	sort: typeof search.sort === "string" && search.sort !== "" ? search.sort : undefined,
	layout: typeof search.layout === "string" && search.layout !== "" ? search.layout : undefined,
	search: typeof search.search === "string" && search.search !== "" ? search.search : undefined,
	dialog: typeof search.dialog === "string" && search.dialog !== "" ? search.dialog : undefined,
	filters: typeof search.filters === "string" && search.filters !== "" ? search.filters : undefined,
	entityId:
		typeof search.entityId === "string" && search.entityId !== "" ? search.entityId : undefined,
});

export const savedViewRouteOptions = {
	gcTime: 0,
	shouldReload: false,
	errorComponent: SavedViewError,
	pendingComponent: ClientPagePending,
	notFoundComponent: SavedViewNotFound,
	validateSearch: validateSavedViewSearch,
};

export const loadSavedView = Effect.fn("loadSavedView")(function* (
	scope: ApiScope,
	reference: SavedViewReference,
	viewPath: string,
) {
	const [prepared, preference] = yield* Effect.all(
		[
			Effect.flatMap(PagesApi, (api) =>
				api.prepare(scope, { payload: { target: { reference, kind: "saved-view" } } }),
			),
			Effect.flatMap(ApplicationsApi, (api) =>
				api.pagePreference(scope, { query: { href: viewPath } }),
			),
		],
		{ concurrency: "unbounded" },
	);
	const entityBrowser = yield* entityBrowserSettings(prepared);
	return { prepared, preference, entityBrowser };
});

export function SavedViewPage({
	loaded,
	search,
}: {
	readonly search: SavedViewSearch;
	readonly loaded: Effect.Success<ReturnType<typeof loadSavedView>>;
}) {
	const { q, add } = search;
	const t = useT();
	const router = useRouter();
	const navigate = useNavigate();
	const { scope, runtime } = useRouteContext({ from: "/_authenticated" });
	const location = useRouterState({
		select: (current) => current.resolvedLocation ?? current.location,
	});
	const pushedAdd = useRef(false);
	const subject = loaded.entityBrowser?.subject.schemas[0];
	const library = loaded.prepared.context.view?.library;
	const schema =
		subject?.owner.kind === "plugin" && loaded.entityBrowser?.subject.schemas.length === 1
			? { slug: subject.slug, owner: subject.owner }
			: undefined;
	const addOpen = add === true && schema !== undefined && library !== undefined;

	const destinations = useLibraryDestinations(addOpen);
	const navigateAddSearch = (update: Record<string, null | string>, replace: boolean) =>
		navigatePageSearch(navigate, {
			update,
			replace,
			location,
			entryKey: historyEntry(location.state).key,
		});
	const applyPreference = useEffectEvent((current: typeof loaded) => {
		const update =
			current.entityBrowser === null
				? null
				: preferredPageSearch(current.preference, current.entityBrowser.layouts, search);
		if (update !== null) {
			const { location: entry } = router.state;
			navigatePageSearch(navigate, {
				update,
				replace: true,
				location: entry,
				entryKey: historyEntry(entry.state).key,
			});
		}
	});
	const rememberControls = (update: PluginPageSearchUpdate) => {
		const { preference, entityBrowser } = loaded;
		if (preference === null || entityBrowser === null) {
			return;
		}
		const change = pagePreferenceChange(update, entityBrowser.layouts, search);
		if (change === null) {
			return;
		}
		runtime.runFork(
			Effect.flatMap(ApplicationsApi, (api) =>
				api.updatePagePreference(scope, { payload: { key: preference.key, ...change } }),
			).pipe(Effect.ignore),
		);
	};
	const closeAdd = () => {
		if (pushedAdd.current) {
			pushedAdd.current = false;
			router.history.back();
			return;
		}
		navigateAddSearch({ q: null, add: null }, true);
	};
	const { open, session } = useEntityPickerSession({
		onDismiss: closeAdd,
		onOpen: (request) => {
			pushedAdd.current = true;
			navigateAddSearch({ add: "true", q: request.initialQuery ?? null }, false);
		},
	});
	const openAdd = (request: PluginBridgePickEntityScreen) =>
		schema === undefined ||
		library === undefined ||
		request.library === undefined ||
		!sameDeclaration(request.schema, schema)
			? Effect.succeed<PickEntityOutcome>({ kind: "cancelled" })
			: open(request);

	useEffect(() => {
		if (!addOpen) {
			pushedAdd.current = false;
		}
	}, [addOpen]);
	useEffect(() => applyPreference(loaded), [loaded]);
	const collections = useCollectionScreens();
	const reminders = useReminderScreen();
	const reports = useReportEntityScreen();
	const reviews = useCollectionReviewScreen();
	const sharing = useShareScreen();
	useClientPageDocument({
		onPickEntity: openAdd,
		onShare: sharing.onShare,
		prepared: loaded.prepared,
		onPageSearch: rememberControls,
		onReportEntity: reports.onReportEntity,
		onEditCollection: collections.onEditCollection,
		onManageReminders: reminders.onManageReminders,
		onAddToCollection: collections.onAddToCollection,
		onManageCollectionReviews: reviews.onManageCollectionReviews,
		onChangeCollectionMembers: collections.onChangeCollectionMembers,
		inert:
			addOpen || collections.open || reviews.open || reminders.open || reports.open || sharing.open,
		title:
			loaded.prepared.context.view === null
				? t(kernelMessage("client.route.saved-view.default-title"))
				: formatDisplayText(t, loaded.prepared.context.view.name),
	});

	return (
		<>
			{addOpen ? (
				<LibraryAdd
					initialQuery={q}
					onBack={closeAdd}
					initialSchema={schema}
					initialLibrary={library}
					destinations={destinations.data ?? []}
					onCreate={(href) => {
						session?.complete({ kind: "create-requested" });
						void navigate({ href, replace: true });
					}}
					onClose={() => {
						if (session) {
							session.complete({ kind: "cancelled" });
						} else {
							closeAdd();
						}
					}}
				/>
			) : null}
			{collections.screen}
			{reviews.screen}
			{reminders.screen}
			{reports.screen}
			{sharing.screen}
		</>
	);
}

function SavedViewNotFound() {
	return (
		<SavedViewNotice
			title={kernelMessage("client.route.saved-view.not-found-title")}
			message={kernelMessage("client.route.saved-view.not-found-detail")}
		/>
	);
}

function SavedViewError() {
	const t = useT();
	const router = useRouter();
	return (
		<SavedViewNotice
			title={kernelMessage("renderer.entity-browser.unavailable")}
			message={kernelMessage("client.route.saved-view.load-failed")}
			action={
				<Button onClick={() => void router.invalidate()}>
					{t(kernelMessage("common.action.try-again"))}
				</Button>
			}
		/>
	);
}

function SavedViewNotice(props: {
	readonly title: Message;
	readonly message: Message;
	readonly action?: React.ReactNode;
}) {
	const t = useT();
	useClearClientPageDocument();
	usePageTitle(t(props.title));
	return (
		<main
			{...mainContentProps}
			className="grid h-full min-h-96 place-content-center px-4 text-center"
		>
			<section
				aria-labelledby="saved-view-notice-title"
				className="grid w-full max-w-120 justify-items-center gap-2"
			>
				<div>
					<h1 id="saved-view-notice-title" className="text-heading font-semibold">
						{t(props.title)}
					</h1>
					<p role="status" className="mt-1 text-body text-text-muted">
						{t(props.message)}
					</p>
				</div>
				{props.action}
			</section>
		</main>
	);
}
