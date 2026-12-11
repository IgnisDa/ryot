import type {
	PublicationUnavailableCode,
	PublicationVisitorPage,
} from "@ryot-io/contract/modules/publications/schemas";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { ClientPageContext } from "@ryot-io/plugin-client-contract";
import { Button, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { Effect } from "effect";
import { useEffect, useMemo, useRef, useState } from "react";

import { browserServerOrigin } from "#/api/origin";
import { isPublicationVisitFailure, PublicationVisitsApi } from "#/api/publications";
import {
	classifyManagedAssetCause,
	mapManagedAssetResolutions,
} from "#/modules/assets/managed-assets";
import { ExternalLinks } from "#/modules/external-links/service";
import type { BackInterceptors } from "#/modules/navigation/back-interceptors";
import { historyEntry } from "#/modules/navigation/history-entry";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { pluginUserPreferences } from "#/modules/pages/bridge/user-settings";
import { PageIframeHost } from "#/modules/pages/runtime/iframe-host";
import { navigatePageSearch } from "#/modules/pages/runtime/page-search";
import { useIsDesktop } from "#/modules/shell/breakpoint";
import { useSafeAreaInsets } from "#/modules/shell/safe-area";
import type { ThemeStore } from "#/modules/theme/store";
import { StatusState } from "#/modules/ui/status-state";
import type { ClientRuntime } from "#/runtime";

import {
	makeVisitSession,
	publishedRouteSearch,
	queryPublication,
	takeVisitCredentials,
	unavailableCode,
	type VisitCredentials,
	type VisitSession,
} from "./visit-session";

type VisitState =
	| { readonly kind: "failed" }
	| { readonly kind: "loading" }
	| { readonly kind: "unavailable"; readonly code: PublicationUnavailableCode }
	| {
			readonly kind: "ready";
			readonly session: VisitSession;
			readonly page: PublicationVisitorPage;
	  };

const unavailableCopy: Record<PublicationUnavailableCode, { title: Message; detail: Message }> = {
	revoked: {
		title: kernelMessage("client.publications.visit.title.link-revoked"),
		detail: kernelMessage("client.publications.visit.unavailable.revoked.detail"),
	},
	expired: {
		title: kernelMessage("client.publications.visit.title.link-expired"),
		detail: kernelMessage("client.publications.visit.unavailable.expired.detail"),
	},
	disabled: {
		title: kernelMessage("client.publications.visit.title.sharing-disabled"),
		detail: kernelMessage("client.publications.visit.unavailable.disabled.detail"),
	},
	"not-found": {
		title: kernelMessage("client.publications.visit.title.link-not-found"),
		detail: kernelMessage("client.publications.visit.unavailable.not-found.detail"),
	},
	"session-expired": {
		title: kernelMessage("client.publications.visit.title.link-needed"),
		detail: kernelMessage("client.publications.visit.unavailable.session-expired.detail"),
	},
	"page-unavailable": {
		title: kernelMessage("client.publications.visit.title.page-unavailable"),
		detail: kernelMessage("client.publications.visit.unavailable.page-unavailable.detail"),
	},
	"bindings-invalid": {
		title: kernelMessage("client.publications.visit.title.page-unavailable"),
		detail: kernelMessage("client.publications.visit.unavailable.page-unavailable.detail"),
	},
	"source-unavailable": {
		title: kernelMessage("client.publications.visit.title.page-unavailable"),
		detail: kernelMessage("client.publications.visit.unavailable.page-unavailable.detail"),
	},
	"snapshot-too-large": {
		title: kernelMessage("client.publications.visit.title.page-unavailable"),
		detail: kernelMessage("client.publications.visit.unavailable.page-unavailable.detail"),
	},
	"dependency-unavailable": {
		title: kernelMessage("client.publications.visit.title.page-unavailable"),
		detail: kernelMessage("client.publications.visit.unavailable.page-unavailable.detail"),
	},
	"snapshot-needs-refresh": {
		title: kernelMessage("client.publications.visit.title.snapshot-needs-refresh"),
		detail: kernelMessage("client.publications.visit.unavailable.snapshot-needs-refresh.detail"),
	},
};

const refused = <A,>(value: A) => Effect.succeed(value);

export function PublicationVisit(props: {
	readonly theme: ThemeStore;
	readonly publicationId: string;
	readonly runtime: ClientRuntime;
	readonly backInterceptors: BackInterceptors;
}) {
	const [attempt, setAttempt] = useState(0);
	const [credentials] = useState(() => {
		const taken = takeVisitCredentials(props.publicationId, window.location.hash);
		if (window.location.hash !== "") {
			window.history.replaceState(
				window.history.state,
				"",
				`${window.location.pathname}${window.location.search}`,
			);
		}
		return taken;
	});
	return (
		<PublicationVisitAttempt
			{...props}
			key={attempt}
			credentials={credentials}
			onReload={() => setAttempt((current) => current + 1)}
		/>
	);
}

function PreviewBanner() {
	const t = useT();
	const router = useRouter();
	const navigate = useNavigate();
	return (
		<div
			role="status"
			className="flex items-center justify-between gap-3 border-b border-border bg-surface-2 px-4 py-2"
		>
			<span className="flex items-center gap-2 text-label font-medium text-text">
				<AppIcon size="sm" name="eye" className="text-text-muted" />
				{t(kernelMessage("client.publications.visit.previewing"))}
			</span>
			<Button
				size="sm"
				variant="ghost"
				onClick={() => {
					if (router.history.canGoBack()) {
						router.history.back();
						return;
					}
					void navigate({ to: "/settings/publications" });
				}}
			>
				{t(kernelMessage("client.publications.visit.exit-preview"))}
			</Button>
		</div>
	);
}

function PublicationVisitAttempt(props: {
	readonly theme: ThemeStore;
	readonly onReload: () => void;
	readonly publicationId: string;
	readonly runtime: ClientRuntime;
	readonly credentials: VisitCredentials;
	readonly backInterceptors: BackInterceptors;
}) {
	const { runtime, credentials, publicationId } = props;
	const t = useT();
	const [state, setState] = useState<VisitState>({ kind: "loading" });
	usePageTitle(
		state.kind === "ready"
			? state.page.publication.title
			: t(kernelMessage("client.publications.visit.page-title")),
	);

	useEffect(() => {
		const fiber = runtime.runFork(
			Effect.gen(function* () {
				const api = yield* PublicationVisitsApi;
				const origin = yield* browserServerOrigin;
				const session = makeVisitSession({ api, origin, credentials, publicationId });
				return { session, page: yield* session.run((scope) => api.page(scope)) };
			}).pipe(
				Effect.match({
					onSuccess: ({ page, session }) => setState({ page, session, kind: "ready" }),
					onFailure: (error) => {
						const code = unavailableCode(error);
						setState(code === null ? { kind: "failed" } : { code, kind: "unavailable" });
					},
				}),
			),
		);
		return () => {
			fiber.interruptUnsafe();
		};
	}, [credentials, publicationId, runtime]);

	if (state.kind === "loading") {
		return (
			<main {...mainContentProps} className="ui-page">
				<StatusMessage tone="pending" className="py-16 text-center text-body">
					{t(kernelMessage("client.publications.visit.opening"))}
				</StatusMessage>
			</main>
		);
	}
	if (state.kind !== "ready") {
		const copy =
			state.kind === "unavailable"
				? unavailableCopy[state.code]
				: {
						detail: kernelMessage("client.publications.visit.load-failed"),
						title: kernelMessage("client.publications.visit.title.page-unavailable"),
					};
		return (
			<main {...mainContentProps} className="ui-page">
				<StatusState className="py-16" title={t(copy.title)} detail={t(copy.detail)} />
			</main>
		);
	}

	return (
		<main {...mainContentProps} className="flex h-dvh flex-col bg-bg">
			{credentials.secret === null && <PreviewBanner />}

			<div className="min-h-0 flex-1">
				<PublicationFrame
					page={state.page}
					runtime={runtime}
					theme={props.theme}
					session={state.session}
					onReload={props.onReload}
					backInterceptors={props.backInterceptors}
				/>
			</div>
		</main>
	);
}

const ITEM_SEARCH_KEY = "item";

function PublicationFrame(props: {
	readonly theme: ThemeStore;
	readonly onReload: () => void;
	readonly session: VisitSession;
	readonly runtime: ClientRuntime;
	readonly page: PublicationVisitorPage;
	readonly backInterceptors: BackInterceptors;
}) {
	const t = useT();
	const desktop = useIsDesktop();
	const insets = useSafeAreaInsets();
	const chromeTriggerRef = useRef<HTMLElement>(null);
	const router = useRouter();
	const navigate = useNavigate();
	const location = useRouterState({ select: (current) => current.location });
	const entry = useMemo(() => historyEntry(location.state), [location.state]);
	const search = location.searchStr.replace(/^\?/, "");
	const item = new URLSearchParams(search).get(ITEM_SEARCH_KEY);
	const navigateSearch = (update: Record<string, null | string>, replace: boolean) =>
		navigatePageSearch(navigate, { update, replace, location, entryKey: entry.key });
	const api = props.runtime.runSync(PublicationVisitsApi);
	const { page, session } = props;
	const context: ClientPageContext = page.context;
	const route = page.context.target.route;
	const path = route?.path ?? "/";
	const navigation = useMemo(
		() => ({
			...entry,
			compact: !desktop,
			edgeBack: item !== null,
			location: { path, search, kind: "route" as const },
			leading: item === null ? ("none" as const) : ("back" as const),
		}),
		[desktop, entry, item, path, search],
	);
	const mutationCompleted = useMemo(
		() => ({ refresh: Effect.void, hint: () => undefined, subscribe: () => () => undefined }),
		[],
	);
	return (
		<PageIframeHost
			active
			page={context}
			viewport={insets}
			theme={props.theme}
			chromeLeading={null}
			navigation={navigation}
			freshnessCheckRevision={0}
			onHeader={() => undefined}
			serverUrl={session.origin}
			servedCatalogs={page.catalogs}
			onOpenDrawer={() => undefined}
			onFlushReady={() => undefined}
			onScreenState={() => undefined}
			onReloadCurrent={props.onReload}
			onOverlayState={() => undefined}
			onKernelShortcut={() => undefined}
			chromeTriggerRef={chromeTriggerRef}
			onReleaseResources={() => undefined}
			mutationCompleted={mutationCompleted}
			compositionHash={page.composition.hash}
			backInterceptors={props.backInterceptors}
			onCheckFreshness={() => Effect.succeed(true)}
			title={formatDisplayText(t, page.publication.title)}
			onPickEntity={() => refused({ kind: "cancelled" as const })}
			onQuery={(request) => queryPublication(session, api, request)}
			onSharePublication={() => refused({ kind: "closed" as const })}
			onEditCollection={() => refused({ kind: "cancelled" as const })}
			onAddToCollection={() => refused({ kind: "cancelled" as const })}
			onManageReminders={() => refused({ kind: "cancelled" as const })}
			onManageCollectionReviews={() => refused({ kind: "cancelled" as const })}
			onChangeCollectionMembers={() => refused({ kind: "cancelled" as const })}
			watchEntities={() => ({ update: () => undefined, dispose: () => undefined })}
			onPageSearch={({ mode, update }) => navigateSearch(update, mode === "replace")}
			onExternalLink={(request) => props.runtime.runSync(ExternalLinks).outcome(request)}
			onDevice={() => refused({ outcome: "failure", reason: "invalid-request" } as const)}
			onUpload={() => refused({ outcome: "failure", reason: "operation-failed" } as const)}
			onEntitySave={() => refused({ outcome: "failure", reason: "invalid-request" } as const)}
			onEnrichment={() => refused({ outcome: "failure", reason: "invalid-request" } as const)}
			documentKey={`publication:${page.publication.publicationId}:${page.publication.revision}`}
			onUserSettings={() => refused({ outcome: "failure", reason: "invalid-request" } as const)}
			onCollection={() => refused({ outcome: "failure", reason: "collection-failed" } as const)}
			onDeviceStorage={() => refused({ outcome: "failure", reason: "invalid-request" } as const)}
			onIosLiveActivity={() => refused({ outcome: "failure", reason: "invalid-request" } as const)}
			onInvokeOperation={() => refused({ outcome: "failure", reason: "operation-failed" } as const)}
			onBackgroundOperation={() =>
				refused({ outcome: "failure", reason: "operation-failed" } as const)
			}
			onCalendarSourceVisibility={() =>
				refused({ outcome: "failure", reason: "invalid-request" } as const)
			}
			onLoadDocument={() =>
				session.run((scope) =>
					api.document(scope, { payload: { compositionHash: page.composition.hash } }),
				)
			}
			onAccount={() =>
				Effect.succeed({
					outcome: "success",
					account: { entitlements: [], preferences: pluginUserPreferences(defaultUserPreferences) },
				} as const)
			}
			onNavigateBack={() => {
				if (item !== null && router.history.canGoBack()) {
					router.history.back();
					return;
				}
				navigateSearch({ [ITEM_SEARCH_KEY]: null }, true);
			}}
			onNavigate={({ mode, target }) => {
				if (target.kind === "entity") {
					navigateSearch({ [ITEM_SEARCH_KEY]: target.entityId }, mode === "replace");
					return;
				}
				const update = publishedRouteSearch(route, target, search);
				if (update !== null) {
					navigateSearch(update, mode === "replace");
				}
			}}
			onAssets={(request) =>
				session
					.run((scope) => api.assets(scope, { payload: { assets: [...request.assets] } }))
					.pipe(
						Effect.match({
							onSuccess: (response) =>
								({
									outcome: "success",
									resolutions: mapManagedAssetResolutions(session.origin, response),
								}) as const,
							onFailure: (error) =>
								({
									outcome: "failure",
									reason: classifyManagedAssetCause(error.cause, isPublicationVisitFailure),
								}) as const,
						}),
					)
			}
		/>
	);
}
