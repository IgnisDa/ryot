import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { useRouteContext, useRouter, useRouterState } from "@tanstack/react-router";
import { Effect, Match, Schema } from "effect";
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useState } from "react";

import { historyEntry } from "#/modules/navigation/history-entry";
import { useMainViewIdentity } from "#/modules/navigation/main-view";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import type { PluginBridgeNavigationState } from "#/modules/pages/bridge/session";
import {
	useRouteDocument,
	VisibleClientPageContext,
} from "#/modules/pages/documents/route-document";
import {
	effectiveCatalogPlugin,
	pluginDraftLocation,
	toPluginLocation,
} from "#/modules/plugins/catalog/location";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import { useScreenLeadingControl } from "#/modules/shell/app-screen";
import {
	useClientPagePresentation,
	useEdge,
	usePluginTitle,
	useShellChrome,
} from "#/modules/shell/authenticated-shell-context";

import { documentOwner } from "./document-key";
import { useHostScreens } from "./host-screens";
import { PageDocumentHost } from "./page-document-host";

const MAX_RETAINED_FRAMES = 3;
class DocumentReloadError extends Schema.TaggedError<
	DocumentReloadError,
	{ readonly brand: unique symbol }
>()("DocumentReloadError", { cause: Schema.Unknown }) {}

const searchString = (value: string) => (value.startsWith("?") ? value.slice(1) : value);

type RouteDocument = NonNullable<ReturnType<typeof useRouteDocument>>;

type FramePool = {
	readonly activeKey: null | string;
	readonly entries: ReadonlyMap<string, FrameEntry>;
};

type FrameEntry = {
	readonly key: string;
	readonly generation: number;
	readonly compositionHash: string;
	readonly document: RouteDocument;
	readonly navigation: PluginBridgeNavigationState;
	readonly location: { readonly pathname: string; readonly searchStr: string };
};

export function retainCompositionRuntime<T>(
	entries: ReadonlyMap<string, T>,
	key: string,
	value: T,
) {
	const next = new Map(entries);
	next.delete(key);
	next.set(key, value);
	while (next.size > MAX_RETAINED_FRAMES) {
		const oldest = next.keys().next().value;
		if (oldest === undefined) {
			break;
		}
		next.delete(oldest);
	}
	return next;
}

export function ClientPageDocumentHost({ children }: { readonly children: ReactNode }) {
	const edge = useEdge();
	const router = useRouter();
	const chrome = useShellChrome();
	const presentation = useClientPagePresentation();
	const publishedTitle = usePluginTitle();
	const chromeLeading = useScreenLeadingControl();
	const routeDocument = useRouteDocument();
	const t = useT();
	const { catalog, invalidationRevision } = usePluginCatalog();
	const { scope, theme, runtime, backInterceptors } = useRouteContext({ from: "/_authenticated" });
	const resolvedLocation = useRouterState({
		select: (state) =>
			state.status === "idle" ? (state.resolvedLocation ?? state.location) : undefined,
	});
	const [selection, setSelection] = useState<{
		readonly document: undefined | RouteDocument;
		readonly location: typeof router.state.location;
	}>(() => ({ document: undefined, location: router.state.location }));
	if (
		resolvedLocation &&
		(selection.document !== routeDocument || selection.location !== resolvedLocation)
	) {
		setSelection({ document: routeDocument, location: resolvedLocation });
	}
	const { document, location } = selection;
	const [pool, setPool] = useState<FramePool>(() => ({ activeKey: null, entries: new Map() }));
	const { entries, activeKey } = pool;
	const [reloadRequest, setReloadRequest] = useState<{
		readonly key: string;
		readonly pathname: string;
		readonly searchStr: string;
		readonly navigationKey: string;
		readonly previousDocument: undefined | RouteDocument;
	}>();

	const rendererContributor = document?.prepared.identity.contributors.find(
		(contributor) =>
			contributor.kind === "plugin" &&
			contributor.pluginId ===
				(document.prepared.context.renderer.kind === "plugin"
					? document.prepared.context.renderer.pluginId
					: undefined),
	);
	const logicalLocation = useMemo(
		() =>
			document
				? Match.value(document.prepared.context.target).pipe(
						Match.when({ kind: "plugin-route" }, ({ path, packageId }) =>
							rendererContributor?.kind === "plugin"
								? toPluginLocation(packageId, location.pathname, location.searchStr)
								: { path, kind: "route" as const, search: searchString(location.searchStr) },
						),
						Match.when({ kind: "entity" }, ({ entityId, entitySchemaSlug }) => ({
							entityId,
							entitySchemaSlug,
							kind: "entity" as const,
							search: searchString(location.searchStr),
						})),
						Match.when({ kind: "saved-view" }, () => ({
							kind: "route" as const,
							path: location.pathname,
							search: searchString(location.searchStr),
						})),
						Match.when({ kind: "plugin-draft" }, ({ path }) =>
							pluginDraftLocation(path, location.searchStr),
						),
						Match.when({ kind: "home" }, () => ({ path: "/", search: "", kind: "route" as const })),
						Match.exhaustive,
					)
				: undefined,
		[document, location.pathname, location.searchStr, rendererContributor],
	);
	const entry = useMemo(() => historyEntry(location.state), [location.state]);
	const navigation = useMemo<undefined | PluginBridgeNavigationState>(
		() =>
			logicalLocation
				? {
						...entry,
						leading: edge.intent,
						compact: edge.compact,
						location: logicalLocation,
						edgeBack: edge.owner === "plugin" && edge.intent === "back",
					}
				: undefined,
		[edge.compact, edge.intent, edge.owner, entry, logicalLocation],
	);

	const [lastSelection, setLastSelection] = useState<{
		readonly pathname: string;
		readonly searchStr: string;
		readonly document: undefined | RouteDocument;
		readonly navigation: undefined | PluginBridgeNavigationState;
	}>();
	const { pathname, searchStr } = location;
	if (
		lastSelection === undefined ||
		lastSelection.document !== document ||
		lastSelection.navigation !== navigation ||
		lastSelection.pathname !== pathname ||
		lastSelection.searchStr !== searchStr
	) {
		setLastSelection({ document, pathname, searchStr, navigation });
		if (document === undefined || navigation === undefined) {
			setReloadRequest(undefined);
			setPool({ entries, activeKey: null });
		} else {
			const active = activeKey === null ? undefined : entries.get(activeKey);
			const sameEntry =
				active?.navigation.key === navigation.key &&
				active.location.pathname === pathname &&
				active.location.searchStr === searchStr;
			const reload =
				reloadRequest !== undefined &&
				reloadRequest.key === activeKey &&
				reloadRequest.navigationKey === navigation.key &&
				reloadRequest.pathname === pathname &&
				reloadRequest.searchStr === searchStr;
			const replaceFrame = reload && reloadRequest.previousDocument !== document;
			if (reloadRequest && (!reload || replaceFrame)) {
				setReloadRequest(undefined);
			}

			const compositionHash = document.prepared.composition.hash;
			const changedDocument =
				active !== undefined &&
				(active.compositionHash !== compositionHash ||
					documentOwner(active.document.prepared) !== documentOwner(document.prepared));
			if (!sameEntry || !changedDocument || replaceFrame) {
				const existing = [...entries.values()].find(
					(candidate) => candidate.compositionHash === compositionHash,
				);
				const generation = replaceFrame
					? (existing?.generation ?? -1) + 1
					: (existing?.generation ?? 0);
				const key = `${compositionHash}:${generation}`;
				const next = new Map(entries);
				if (replaceFrame) {
					next.delete(reloadRequest.key);
					if (existing) {
						next.delete(existing.key);
					}
				}
				setPool({
					activeKey: key,
					entries: retainCompositionRuntime(next, key, {
						key,
						document,
						generation,
						navigation,
						compositionHash,
						location: { pathname, searchStr },
					}),
				});
			}
		}
	}

	const pendingPage = useRouterState({
		select: ({ matches }) => {
			const leaf = matches.at(-1);
			return leaf?.status === "pending" && leaf.staticData.clientPage === true;
		},
	});
	const displayedKey = routeDocument === undefined && !pendingPage ? null : activeKey;
	const activeDocument = displayedKey === null ? undefined : entries.get(displayedKey)?.document;
	useMainViewIdentity(
		activeDocument === undefined
			? undefined
			: `${displayedKey}\n${documentOwner(activeDocument.prepared)}`,
	);
	const presentationOwner = activeDocument && documentOwner(activeDocument.prepared);
	useLayoutEffect(() => {
		if (displayedKey === null || presentationOwner === undefined) {
			return undefined;
		}
		presentation.activate(displayedKey);
		return () => presentation.deactivate(displayedKey);
	}, [displayedKey, presentationOwner, presentation]);

	const reloadCurrent = useCallback(
		(key: string) => {
			const before = entries.get(key);
			if (before === undefined) {
				return;
			}
			const request = {
				key,
				previousDocument: document,
				pathname: before.location.pathname,
				searchStr: before.location.searchStr,
				navigationKey: before.navigation.key,
			};
			setReloadRequest(request);
			Effect.runFork(
				Effect.tryPromise({
					try: () => router.invalidate(),
					catch: (cause) => new DocumentReloadError({ cause }),
				}).pipe(
					Effect.catch(() =>
						Effect.sync(() =>
							setReloadRequest((current) => (current === request ? undefined : current)),
						),
					),
				),
			);
		},
		[document, entries, router],
	);

	const screens = useHostScreens(activeDocument?.savedView ? activeDocument : undefined, location);

	const titleFor = ({ prepared }: RouteDocument) => {
		const { view, target } = prepared.context;
		return Match.value(target).pipe(
			Match.when({ kind: "plugin-route" }, ({ packageId }) => {
				const plugin = effectiveCatalogPlugin(catalog, packageId);
				return t(plugin?.name ?? kernelMessage("client.route.plugin.fallback-title"));
			}),
			Match.when({ kind: "saved-view" }, () =>
				view
					? formatDisplayText(t, view.name)
					: t(kernelMessage("client.route.saved-view.default-title")),
			),
			Match.when({ kind: "entity" }, () => t(kernelMessage("client.route.entity.details"))),
			Match.when({ kind: "plugin-draft" }, () =>
				t(kernelMessage("client.assistant.plugin-draft.default-name")),
			),
			Match.when({ kind: "home" }, () => t(kernelMessage("client.shell.home"))),
			Match.exhaustive,
		);
	};

	const activeEntry = displayedKey === null ? undefined : entries.get(displayedKey);
	return (
		<VisibleClientPageContext value={activeEntry !== undefined}>
			{entries.size > 0 && (
				<main
					{...(activeEntry ? mainContentProps : {})}
					aria-hidden={activeEntry ? undefined : true}
					className="absolute inset-0 min-h-0 overflow-hidden"
					style={{ visibility: activeEntry ? "visible" : "hidden" }}
				>
					{activeEntry ? (
						<ClientPageTitle title={publishedTitle ?? titleFor(activeEntry.document)} />
					) : null}
					{/* Moving an iframe in the DOM reloads it, so surviving frames keep a fixed order. */}
					{sortBy([...entries.values()], (frameEntry) => frameEntry.key).map((frameEntry) => {
						const active = frameEntry.key === displayedKey;
						return (
							<div
								key={frameEntry.key}
								className="absolute inset-0"
								aria-hidden={active ? undefined : true}
								style={{ visibility: active ? "visible" : "hidden" }}
							>
								<PageDocumentHost
									theme={theme}
									scope={scope}
									active={active}
									chrome={chrome}
									runtime={runtime}
									owner={frameEntry.key}
									presentation={presentation}
									edgeLeading={chromeLeading}
									inert={active && screens.inert}
									backInterceptors={backInterceptors}
									title={titleFor(frameEntry.document)}
									prepared={frameEntry.document.prepared}
									preservePicker={active && screens.addOpen}
									freshnessCheckRevision={invalidationRevision}
									onHostScreen={active ? screens.open : undefined}
									onReloadCurrent={() => reloadCurrent(frameEntry.key)}
									onPageSearch={active ? screens.onPageSearch : undefined}
									navigation={active && navigation ? navigation : frameEntry.navigation}
								/>
							</div>
						);
					})}
					{activeEntry ? screens.screen : null}
				</main>
			)}
			{children}
		</VisibleClientPageContext>
	);
}

function ClientPageTitle(props: { readonly title: string }) {
	usePageTitle(props.title);
	return null;
}
