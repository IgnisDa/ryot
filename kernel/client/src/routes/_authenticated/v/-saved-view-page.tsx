import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import {
	sameDeclaration,
	type SavedViewReference,
} from "@ryot-io/contract/modules/plugins/references";
import {
	EntityBrowserLayout,
	EntityBrowserSavedViewSettings,
} from "@ryot-io/contract/modules/saved-views/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type {
	PickEntityOutcome,
	PluginBridgePickEntityScreen,
} from "@ryot-io/plugin-client-contract";
import { Button } from "@ryot-io/plugin-ui-sdk";
import { useNavigate, useRouteContext, useRouter, useRouterState } from "@tanstack/react-router";
import { Effect, Result, Schema } from "effect";
import { useEffect, useRef } from "react";

import { PagesApi } from "#/api/pages";
import type { ApiScope } from "#/api/scope";
import { useCollectionReviewScreen } from "#/modules/collections/review-screen";
import { useCollectionScreens } from "#/modules/collections/screens";
import { historyEntry } from "#/modules/navigation/history-entry";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { useClearClientPageDocument, useClientPageDocument } from "#/modules/pages/documents/state";
import { ClientPagePending } from "#/modules/pages/loading";
import { navigatePageSearch } from "#/modules/pages/runtime/page-search";
import { EntityPickerModal } from "#/modules/provider-add/modal";
import { useEntityPickerSession } from "#/modules/provider-add/picker-session";
import { useShareScreen } from "#/modules/publications/share-screen";
import { useReminderScreen } from "#/modules/reminders/screens";
import { ClientStorage } from "#/persistence/storage";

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
	let prepared = yield* Effect.flatMap(PagesApi, (api) =>
		api.prepare(scope, { payload: { target: { reference, kind: "saved-view" } } }),
	);
	const settings = yield* entityBrowserSettings(prepared);
	if (settings !== null) {
		const storedLayout = yield* Effect.flatMap(ClientStorage, (storage) =>
			storage.getSavedViewLayout(scope, viewPath),
		);
		if (settings.layouts.includes(storedLayout)) {
			prepared = {
				...prepared,
				context: { ...prepared.context, settings: { ...settings, defaultLayout: storedLayout } },
			};
		}
	}
	return { prepared, viewPath, entityBrowser: settings };
});

export function SavedViewPage({
	loaded,
	search: { q, add, layout },
}: {
	readonly search: SavedViewSearch;
	readonly loaded: Effect.Success<ReturnType<typeof loadSavedView>>;
}) {
	const t = useT();
	const router = useRouter();
	const navigate = useNavigate();
	const { scope, runtime } = useRouteContext({ from: "/_authenticated" });
	const location = useRouterState({
		select: (current) => current.resolvedLocation ?? current.location,
	});
	const pushedAdd = useRef(false);
	const addAction = loaded.entityBrowser?.addAction;
	const providerAddAction = addAction?.type === "provider-search" ? addAction : null;
	const addOpen = add === true && providerAddAction !== null;

	const navigateAddSearch = (update: Record<string, null | string>, replace: boolean) =>
		navigatePageSearch(navigate, {
			update,
			replace,
			location,
			entryKey: historyEntry(location.state).key,
		});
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
		providerAddAction === null ||
		request.library === undefined ||
		!sameDeclaration(request.schema, providerAddAction.schema)
			? Effect.succeed<PickEntityOutcome>({ kind: "cancelled" })
			: open(request);

	useEffect(() => {
		if (!addOpen) {
			pushedAdd.current = false;
		}
	}, [addOpen]);
	useEffect(() => {
		if (layout === undefined) {
			return;
		}
		const settings = loaded.entityBrowser;
		const decodedLayout = Schema.decodeUnknownResult(EntityBrowserLayout)(layout);
		if (
			settings === null ||
			Result.isFailure(decodedLayout) ||
			!settings.layouts.includes(decodedLayout.success)
		) {
			return;
		}
		void runtime.runPromise(
			Effect.flatMap(ClientStorage, (storage) =>
				storage.setSavedViewLayout(scope, loaded.viewPath, decodedLayout.success),
			),
		);
	}, [layout, loaded.entityBrowser, loaded.viewPath, runtime, scope]);
	const collections = useCollectionScreens();
	const reminders = useReminderScreen();
	const reviews = useCollectionReviewScreen();
	const share = useShareScreen();
	useClientPageDocument({
		onPickEntity: openAdd,
		prepared: loaded.prepared,
		onSharePublication: share.onSharePublication,
		onEditCollection: collections.onEditCollection,
		onManageReminders: reminders.onManageReminders,
		onAddToCollection: collections.onAddToCollection,
		onManageCollectionReviews: reviews.onManageCollectionReviews,
		onChangeCollectionMembers: collections.onChangeCollectionMembers,
		inert: addOpen || collections.open || reviews.open || reminders.open || share.open,
		title:
			loaded.prepared.context.view === null
				? t(kernelMessage("client.route.saved-view.default-title"))
				: formatDisplayText(t, loaded.prepared.context.view.name),
	});

	return (
		<>
			{addOpen ? (
				<EntityPickerModal
					initialQuery={q}
					onClose={closeAdd}
					onComplete={session?.complete}
					schema={providerAddAction.schema}
					library={providerAddAction.library}
					onCreate={(href) => void navigate({ href, replace: true })}
				/>
			) : null}
			{collections.screen}
			{reviews.screen}
			{reminders.screen}
			{share.screen}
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
				className="grid w-[min(100%,480px)] justify-items-center gap-2"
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
