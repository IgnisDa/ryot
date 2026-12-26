import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PluginPageSearchUpdate } from "@ryot-io/plugin-client-contract";
import { useRyot } from "@ryot-io/plugin-client-sdk/react";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { useBlocker, useNavigate, useRouter } from "@tanstack/react-router";
import { Effect } from "effect";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import { classifyCollectionFailure, mutateCollection } from "#/api/collections";
import { PublicApi } from "#/api/public";
import type { ApiScope } from "#/api/scope";
import { ManagedAssetsService } from "#/modules/assets/managed-assets";
import { Uploads } from "#/modules/assets/uploads";
import { useShowAssistant } from "#/modules/assistant/panel-context";
import { resolveBackgroundSubmissionTarget } from "#/modules/background-submissions/service";
import { useBackgroundSubmissionTray } from "#/modules/background-submissions/tray";
import { DeviceService } from "#/modules/device/service";
import { type FileDownloadRequest, FileDownloads } from "#/modules/downloads/file";
import { useEntitlement } from "#/modules/entitlements/context";
import { loadEntitlements } from "#/modules/entitlements/service";
import { EntityWatchService, type WatchEntities } from "#/modules/entity-watches/service";
import { subscribeNativeResume } from "#/modules/entity-watches/transport";
import { ExternalLinks } from "#/modules/external-links/service";
import { IosLiveActivitiesService } from "#/modules/ios-live-activities/service";
import type { BackInterceptors } from "#/modules/navigation/back-interceptors";
import { useStepBack } from "#/modules/navigation/step-back";
import { calendarSourceVisibilityOutcome } from "#/modules/pages/bridge/calendar-sources";
import { deviceStorageOutcome } from "#/modules/pages/bridge/device-storage";
import { enrichmentOutcome } from "#/modules/pages/bridge/enrichment";
import { entitySaveOutcome } from "#/modules/pages/bridge/entity-saves";
import { PluginOperationsService } from "#/modules/pages/bridge/operations";
import { pluginQueryOutcome } from "#/modules/pages/bridge/queries";
import type {
	PluginBridgeHostHandlers,
	PluginBridgeNavigationState,
} from "#/modules/pages/bridge/session";
import { accountOutcome, pluginUserSettingsOutcome } from "#/modules/pages/bridge/user-settings";
import type { PreviewCapture } from "#/modules/pages/capture/service";
import { PreviewCaptureAction } from "#/modules/pages/capture/sheet";
import { PageRecovery } from "#/modules/pages/notice";
import { ClientPageFreshness } from "#/modules/pages/preparation/freshness";
import { PageIframeHost, PluginChromeFrame } from "#/modules/pages/runtime/iframe-host";
import { toNavigationRequest } from "#/modules/plugins/catalog/location";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import type {
	ClientPagePresentationController,
	ShellChrome,
} from "#/modules/shell/authenticated-shell-context";
import { HOME_HREF } from "#/modules/shell/destinations";
import type { ThemeStore } from "#/modules/theme/store";
import { ClientStorage } from "#/persistence/storage";
import type { ClientRuntime } from "#/runtime";

import { documentOwner } from "./document-key";
import { useExportedImage } from "./exported-image";
import { isReadOnlyFrame } from "./page-frame";
import { navigatePageSearch } from "./page-search";
import {
	canPromptForLiveActivity,
	deviceCapability,
	usePluginPermissions,
} from "./plugin-permissions";

export function PageDocumentHost(props: {
	readonly title: Text;
	readonly owner: string;
	readonly active: boolean;
	readonly scope: ApiScope;
	readonly inert?: boolean;
	readonly theme: ThemeStore;
	readonly chrome: ShellChrome;
	readonly runtime: ClientRuntime;
	readonly edgeLeading: ReactNode;
	readonly preservePicker?: boolean;
	readonly onReloadCurrent: () => void;
	readonly prepared: PreparedClientPage;
	readonly freshnessCheckRevision: number;
	readonly embedded?: "inline" | "preview";
	readonly backInterceptors: BackInterceptors;
	readonly navigation: PluginBridgeNavigationState;
	readonly presentation: ClientPagePresentationController;
	readonly onHostScreen?: PluginBridgeHostHandlers["onHostScreen"];
	readonly onPageSearch?: (update: PluginPageSearchUpdate) => void;
	readonly onCaptureReady?: (capture: undefined | PreviewCapture) => void;
}) {
	const t = useT();
	const ryot = useRyot();
	const router = useRouter();
	const navigate = useNavigate();
	const stepBack = useStepBack();
	const active = useRef(props.active);
	const frameKey = `${props.owner}:${props.navigation.key}`;
	const flush = useRef<undefined | (() => Effect.Effect<boolean>)>(undefined);
	useBlocker({
		enableBeforeUnload: false,
		shouldBlockFn: () =>
			props.embedded !== "preview" && flush.current !== undefined
				? props.runtime.runPromise(flush.current().pipe(Effect.map((flushed) => !flushed)))
				: false,
	});
	const { catalog } = usePluginCatalog();
	const backgroundSubmissions = useBackgroundSubmissionTray();
	const [capture, setCapture] = useState<PreviewCapture>();
	const captureReady = useCallback(
		(next: undefined | PreviewCapture) => setCapture(() => next),
		[],
	);
	const canCapture = useEntitlement("pro");
	const { context, identity } = props.prepared;
	const renderer = context.renderer;
	const readOnlyFrame = isReadOnlyFrame(context.target);
	const api = props.runtime.runSync(AuthenticatedApi);
	const storage = props.runtime.runSync(ClientStorage);
	const scope = useMemo(
		(): ApiScope => (readOnlyFrame ? { ...props.scope, readOnlyFrame } : props.scope),
		[readOnlyFrame, props.scope],
	);
	const draft = useMemo(() => {
		const { target } = context;
		if (target.kind !== "plugin-draft") {
			return undefined;
		}
		const contributor = identity.contributors.find(
			(candidate) => candidate.kind === "plugin" && candidate.pluginId === target.pluginId,
		);
		return contributor?.kind === "plugin"
			? { identity: target, packageId: contributor.packageId }
			: undefined;
	}, [context, identity.contributors]);
	const { draftCatalogs } = props.prepared;
	const servedCatalogs = useMemo(
		() =>
			context.target.kind === "plugin-draft" && draftCatalogs !== undefined
				? { [context.target.pluginId]: draftCatalogs }
				: undefined,
		[draftCatalogs, context.target],
	);
	const frameScope = useRef<ApiScope | undefined>(scope);
	const rendererPlugin =
		renderer.kind === "plugin"
			? catalog.find(({ pluginId }) => pluginId === renderer.pluginId)
			: undefined;

	const checkFreshness = useCallback(
		() => props.runtime.runSync(ClientPageFreshness).check(scope, identity),
		[identity, props.runtime, scope],
	);
	const subscribeResume = useCallback(
		(resumed: () => void) => {
			const removeNative = subscribeNativeResume(resumed);
			const removeAlerts = props.runtime.runSync(DeviceService).subscribeAlerts(resumed);
			return () => {
				removeNative();
				removeAlerts();
			};
		},
		[props.runtime],
	);
	const watchEntities = useCallback<WatchEntities>(
		(interest, onUpdate) =>
			props.runtime.runSync(
				Effect.map(EntityWatchService, (service) =>
					service.watch(scope, interest, onUpdate, () => active.current),
				),
			),
		[props.runtime, scope],
	);
	useLayoutEffect(() => {
		frameScope.current = scope;
		return () => {
			frameScope.current = undefined;
		};
	}, [scope]);
	useLayoutEffect(() => {
		active.current = props.active;
		props.runtime.runSync(Effect.map(EntityWatchService, (service) => service.refresh(scope)));
	}, [props.active, props.runtime, scope]);
	const viewport = useMemo(
		() => ({ safeAreaTop: props.chrome.safeAreaTop, safeAreaBottom: props.chrome.safeAreaBottom }),
		[props.chrome.safeAreaBottom, props.chrome.safeAreaTop],
	);
	useEffect(() => {
		props.runtime.runFork(
			props.runtime.runSync(DeviceService).setFrameActive(frameKey, props.active),
		);
	}, [props.active, frameKey, props.runtime]);
	useLayoutEffect(() => {
		return () => {
			props.runtime.runFork(props.runtime.runSync(DeviceService).releaseFrame(frameKey));
		};
	}, [frameKey, props.runtime]);

	const liveFrame = useRef<string | undefined>(undefined);
	const frameBinding = JSON.stringify([
		frameKey,
		identity.compositionHash,
		props.freshnessCheckRevision,
	]);
	useLayoutEffect(() => {
		liveFrame.current = props.active && !props.inert ? frameBinding : undefined;
		return () => {
			liveFrame.current = undefined;
		};
	}, [frameBinding, props.active, props.inert]);
	const exportedImage = useExportedImage();
	const current = () => frameScope.current === scope && liveFrame.current === frameBinding;
	const { review, dialog, authorize } = usePluginPermissions({
		scope,
		catalog,
		current,
		identity,
		fresh: checkFreshness,
		embedded: props.embedded,
		back: props.backInterceptors,
		permissions: storage.permissions,
		active: props.active && !props.inert,
		decline: () => {
			void navigate({ href: "/home", replace: true });
		},
	});
	const exportFile = (request: FileDownloadRequest, isAuthorized: () => boolean) =>
		props.runtime
			.runSync(FileDownloads)
			.download(request, isAuthorized)
			.pipe(
				Effect.match({
					onSuccess: () => ({ outcome: "success", value: { status: "done" } }) as const,
					onFailure: (error) =>
						error.denied
							? ({ outcome: "success", value: { status: "denied" } } as const)
							: ({ outcome: "failure", reason: "transport" } as const),
				}),
			);
	if (review) {
		return props.embedded === "inline" ? (
			review
		) : (
			<PluginChromeFrame
				hideTitle
				leading={props.edgeLeading}
				compact={props.navigation.compact}
				safeAreaTop={viewport.safeAreaTop}
				title={t(kernelMessage("client.permissions.access"))}
			>
				{review}
			</PluginChromeFrame>
		);
	}
	return (
		<>
			{dialog}
			{exportedImage.dialog}
			<PageIframeHost
				page={context}
				{...(servedCatalogs === undefined ? {} : { servedCatalogs })}
				theme={props.theme}
				viewport={viewport}
				inert={props.inert}
				active={props.active}
				embedded={props.embedded}
				serverUrl={scope.serverUrl}
				recovery={<PageRecovery />}
				navigation={props.navigation}
				watchEntities={watchEntities}
				subscribeResume={subscribeResume}
				chromeLeading={props.edgeLeading}
				onCheckFreshness={checkFreshness}
				preservePicker={props.preservePicker}
				onReloadCurrent={props.onReloadCurrent}
				onOpenDrawer={props.chrome.onOpenDrawer}
				backInterceptors={props.backInterceptors}
				chromeTriggerRef={props.chrome.triggerRef}
				mutationCompleted={ryot.mutationCompleted}
				documentKey={documentOwner(props.prepared)}
				onKernelShortcut={props.chrome.onKernelShortcut}
				compositionHash={props.prepared.composition.hash}
				freshnessCheckRevision={props.freshnessCheckRevision}
				onFlushReady={(handler) => {
					flush.current = handler;
				}}
				onCaptureReady={props.onCaptureReady ?? (draft ? captureReady : undefined)}
				title={rendererPlugin === undefined ? props.title : t(rendererPlugin.name)}
				onUpload={(request) => props.runtime.runSync(Uploads).outcome(scope, request)}
				onScreenState={(state) => props.presentation.publishReadiness(props.owner, state)}
				onExternalLink={(request) => props.runtime.runSync(ExternalLinks).outcome(request)}
				onHeader={(publication) => props.presentation.publishHeader(props.owner, publication)}
				onEnrichment={(request) => enrichmentOutcome(api, scope, identity.contributors, request)}
				onEntitySave={(request) => entitySaveOutcome(api, scope, identity.contributors, request)}
				onAssets={(request) =>
					props.runtime.runSync(ManagedAssetsService).outcome(scope, request.assets)
				}
				onHostScreen={(request) =>
					props.onHostScreen?.(request) ?? Effect.succeed({ kind: "cancelled" })
				}
				onDeviceStorage={(request) =>
					deviceStorageOutcome(storage, scope, identity.contributors, request)
				}
				onOverlayState={({ covering }) => {
					props.presentation.publishOverlayCount(props.owner, covering);
				}}
				onReleaseResources={() => {
					props.runtime.runFork(props.runtime.runSync(DeviceService).releaseFrame(frameKey));
				}}
				onNavigateBack={() => {
					if (!props.embedded) {
						stepBack(() => void navigate({ replace: true, href: HOME_HREF }));
					}
				}}
				onLoadDocument={() =>
					bindAuthenticatedGroup(api, "pages")(scope, (group) =>
						group.document({ payload: { identity } }),
					)
				}
				onUserSettings={(request) =>
					pluginUserSettingsOutcome({
						api,
						scope,
						request,
						contributors: identity.contributors,
						currentScope: () => frameScope.current,
					})
				}
				onCalendarSourceVisibility={(request) =>
					calendarSourceVisibilityOutcome(api, scope, identity, request).pipe(
						Effect.tap((outcome) =>
							outcome.outcome === "success" ? ryot.mutationCompleted.refresh : Effect.void,
						),
					)
				}
				onQuery={(request) =>
					pluginQueryOutcome(api, {
						scope,
						storage,
						request,
						namespace: renderer.kind === "plugin" ? renderer.pluginId : KERNEL_NAMESPACE,
						...(draft === undefined ? {} : { draft: draft.identity }),
					})
				}
				onAccount={() =>
					accountOutcome({
						api,
						scope,
						currentScope: () => frameScope.current,
						entitlements: loadEntitlements(scope.serverUrl).pipe(
							Effect.provideService(PublicApi, props.runtime.runSync(PublicApi)),
						),
					})
				}
				onPageSearch={({ mode, update }) => {
					if (props.embedded) {
						return;
					}
					props.onPageSearch?.(update);
					navigatePageSearch(navigate, {
						update,
						replace: mode === "replace",
						entryKey: props.navigation.key,
						location: router.state.location,
					});
				}}
				onNavigate={(request) => {
					const navigation = toNavigationRequest(request, catalog, draft);
					if (props.embedded !== "preview" && navigation !== undefined) {
						void navigate({
							href: navigation.href,
							replace: navigation.replace,
							state: (previous) => ({
								...previous,
								ryotEntryKey: navigation.replace ? props.navigation.key : createUuid(),
							}),
						});
					}
				}}
				onInvokeOperation={(request) => {
					const target = identity.operationTargets.find(
						(candidate) => candidate.packageId === request.packageId,
					);
					if (target === undefined) {
						return Effect.succeed({
							outcome: "failure" as const,
							reason: "operation-failed" as const,
						});
					}
					return props.runtime
						.runSync(PluginOperationsService)
						.invoke({ scope, request, contentHash: target.contentHash });
				}}
				onIosLiveActivity={(request) =>
					Effect.gen(function* () {
						const access = yield* authorize(
							"live-activities",
							request.pluginId,
							canPromptForLiveActivity(request.action),
						);
						if (access.status !== "allowed") {
							return { value: access, outcome: "success" } as const;
						}
						return yield* props.runtime
							.runSync(IosLiveActivitiesService)
							.outcome(scope, identity.contributors, active.current, request, access.authorized);
					})
				}
				onCollection={(request) =>
					mutateCollection(api, scope, request).pipe(
						Effect.tap(() =>
							request.action === "create"
								? Effect.promise(() => router.invalidate()).pipe(Effect.ignoreCause)
								: Effect.void,
						),
						Effect.tap(() => ryot.mutationCompleted.refresh),
						Effect.match({
							onSuccess: (response) => ({ response, outcome: "success" }) as const,
							onFailure: (error) =>
								({ outcome: "failure", reason: classifyCollectionFailure(error) }) as const,
						}),
					)
				}
				onBackgroundOperation={(request, binding) => {
					const failure = { outcome: "failure", reason: "operation-failed" } as const;
					const target = resolveBackgroundSubmissionTarget(identity, catalog, request.packageId);
					if (target === undefined || backgroundSubmissions === null) {
						return Effect.succeed(failure);
					}
					const reservation = backgroundSubmissions.reserve({
						binding,
						request,
						target: { ...target, ...(readOnlyFrame ? { readOnlyFrame } : {}) },
					});
					return Effect.succeed(
						reservation === undefined ? failure : ({ reservation, outcome: "success" } as const),
					);
				}}
				onDevice={(request) =>
					Effect.gen(function* () {
						const service = props.runtime.runSync(DeviceService);
						if (request.action === "return-shortcut") {
							return yield* service.outcome(
								scope,
								identity.contributors,
								frameKey,
								active.current,
								request,
								current,
							);
						}
						if (request.action === "export-file" && identity.kind === "kernel-saved-view") {
							const denied = { outcome: "success", value: { status: "denied" } } as const;
							if (props.embedded || !current() || request.source.type !== "image/png") {
								return denied;
							}
							const answer = yield* exportedImage.confirm(request);
							return answer.kind === "save" ? yield* exportFile(request, current) : denied;
						}
						const access = yield* authorize(
							deviceCapability(request),
							"pluginId" in request ? request.pluginId : undefined,
							request.action !== "cancel" && (request.action !== "awake" || request.enabled),
						);
						if (access.status !== "allowed") {
							return { value: access, outcome: "success" } as const;
						}
						if (request.action !== "export-file") {
							return yield* service.outcome(
								scope,
								identity.contributors,
								frameKey,
								active.current,
								request,
								access.authorized,
							);
						}
						return yield* exportFile(request, access.authorized);
					})
				}
			/>
			{props.active && props.embedded === undefined && canCapture && draft && (
				<DraftCaptureAction
					capture={capture}
					draft={draft.identity}
					compact={props.navigation.compact}
					safeAreaBottom={viewport.safeAreaBottom}
				/>
			)}
		</>
	);
}

function DraftCaptureAction(props: {
	readonly compact: boolean;
	readonly safeAreaBottom: number;
	readonly capture: undefined | PreviewCapture;
	readonly draft: Extract<
		PreparedClientPage["context"]["target"],
		{ readonly kind: "plugin-draft" }
	>;
}) {
	const showAssistant = useShowAssistant();
	const { pluginId, revisionId, draftRevision } = props.draft;
	return (
		<div className="absolute right-4 z-10 mb-4" style={{ bottom: props.safeAreaBottom }}>
			<PreviewCaptureAction
				capture={props.capture}
				send={{ onSent: showAssistant }}
				layout={props.compact ? "phone" : "full"}
				identity={{ pluginId, revisionId, draftRevision }}
			/>
		</div>
	);
}
