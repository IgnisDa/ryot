import { isEntitled } from "@ryot-io/contract/schema/entitlement";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute, Outlet } from "@tanstack/react-router";
import { Effect, Stream } from "effect";
import { useEffect, useMemo } from "react";

import { PluginsApi } from "#/api/plugins";
import { KernelRyotProvider } from "#/api/ryot-client-provider";
import { AnalyticsProvider } from "#/modules/analytics/provider";
import { rememberDeletionProof } from "#/modules/auth/remote-deletion";
import { protectedRouteGuard } from "#/modules/auth/route-gates";
import { AuthService } from "#/modules/auth/service";
import { BackgroundSubmissionsProvider } from "#/modules/background-submissions/tray";
import { EntitlementsProvider } from "#/modules/entitlements/context";
import { loadEntitlements } from "#/modules/entitlements/service";
import { EntityWatchService } from "#/modules/entity-watches/service";
import { AuthenticatedMessages } from "#/modules/i18n/authenticated-messages";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { ClientPageDocumentProvider } from "#/modules/pages/documents/state";
import { ClientPageDocumentHost } from "#/modules/pages/runtime/document-host";
import { PluginCatalogProvider } from "#/modules/plugins/catalog/provider";
import { PluginCatalogService } from "#/modules/plugins/catalog/service";
import { WhatsNew } from "#/modules/release-notes/whats-new";
import { AuthenticatedShell } from "#/modules/shell/authenticated-shell";
import { ClientStorage } from "#/persistence/storage";

export const Route = createFileRoute("/_authenticated")({
	component: AuthenticatedLayout,
	pendingComponent: RestoringSession,
	errorComponent: AuthenticatedLoadError,
	beforeLoad: ({ context, location }) =>
		context.runtime.runPromise(
			protectedRouteGuard(location.href).pipe(
				Effect.map((authenticated) => {
					const entry = context.ryotClients.get(authenticated.scope);
					return { ...authenticated, ryot: entry.client, hostServices: entry.hostServices };
				}),
			),
		),
	loader: ({ context, abortController }) =>
		context.runtime.runPromise(
			Effect.gen(function* () {
				const [catalog, entitlements] = yield* Effect.all(
					[
						Effect.flatMap(PluginCatalogService, (service) =>
							service.load(context.ryot, context.scope),
						),
						loadEntitlements(context.server),
					],
					{ concurrency: "unbounded" },
				);
				return { catalog, entitlements };
			}),
			{ signal: abortController.signal },
		),
});

function RestoringSession() {
	const t = useT();
	usePageTitle(t(kernelMessage("client.route.authenticated.restoring-title")));
	return (
		<main
			{...mainContentProps}
			className="grid min-h-dvh place-content-center gap-2 px-6 text-center"
		>
			<h1 className="text-heading font-semibold text-text">
				{t(kernelMessage("client.route.authenticated.restoring-heading"))}
			</h1>
			<p role="status" className="text-body text-text-muted">
				{t(kernelMessage("client.route.authenticated.restoring-detail"))}
			</p>
		</main>
	);
}

function AuthenticatedLoadError() {
	const t = useT();
	usePageTitle(t(kernelMessage("client.route.authenticated.load-failed-title")));
	return (
		<main
			{...mainContentProps}
			className="grid min-h-dvh place-content-center gap-2 px-6 text-center"
		>
			<h1 className="text-heading font-semibold text-text">
				{t(kernelMessage("client.route.authenticated.load-failed-title"))}
			</h1>
			<p role="alert" className="text-body text-text-muted">
				{t(kernelMessage("client.route.authenticated.load-failed-detail"))}
			</p>
		</main>
	);
}

function AuthenticatedLayout() {
	const { catalog, entitlements } = Route.useLoaderData();
	const { ryot, i18n, scope, runtime, ryotClients, hostServices } = Route.useRouteContext();
	const { userId, serverUrl } = scope;
	const session = runtime.runSync(AuthService).session(serverUrl).getSnapshot();
	const ownSession =
		session.status === "authenticated" &&
		session.accessClass === "standard" &&
		session.impersonation === undefined;
	useEffect(() => {
		if (!ownSession) {
			return undefined;
		}
		const controller = new AbortController();
		runtime.runFork(rememberDeletionProof({ userId, serverUrl }).pipe(Effect.ignore), {
			signal: controller.signal,
		});
		return () => controller.abort();
	}, [runtime, ownSession, serverUrl, userId]);
	useEffect(
		() =>
			runtime.runSync(
				Effect.map(EntityWatchService, (service) => service.acquire({ userId, serverUrl })),
			),
		[runtime, serverUrl, userId],
	);
	useEffect(() => {
		const controller = new AbortController();
		runtime.runFork(
			Effect.flatMap(EntityWatchService, (service) =>
				Stream.runForEach(service.derivedDataUpdates({ userId, serverUrl }), () =>
					Effect.sync(ryot.mutationCompleted.hint),
				),
			),
			{ signal: controller.signal },
		);
		return () => controller.abort();
	}, [runtime, ryot, serverUrl, userId]);
	const loadPluginCatalogs = useMemo(
		() =>
			runtime.runSync(
				Effect.map(
					PluginsApi,
					(api) => (locale: string) =>
						Effect.map(api.messages({ userId, serverUrl }, locale), ({ catalogs }) => catalogs),
				),
			),
		[runtime, serverUrl, userId],
	);
	const rememberInterfaceLocale = (preference: null | string) =>
		runtime.runSync(
			Effect.flatMap(ClientStorage, (storage) => storage.setInterfaceLocale(preference)),
		);
	return (
		<EntitlementsProvider entitlements={entitlements}>
			<KernelRyotProvider client={ryot} store={ryotClients} hostServices={hostServices}>
				<PluginCatalogProvider scope={scope} runtime={runtime} initialCatalog={catalog}>
					<AuthenticatedMessages
						store={i18n}
						load={loadPluginCatalogs}
						fallback={<RestoringSession />}
						canInitializeLocale={ownSession}
						onInterfaceLocale={rememberInterfaceLocale}
					>
						<BackgroundSubmissionsProvider
							scope={scope}
							runtime={runtime}
							onSucceeded={() => runtime.runFork(ryot.mutationCompleted.refresh)}
						>
							<AuthenticatedShell isPro={isEntitled(entitlements, "pro")}>
								<AnalyticsProvider
									scope={scope}
									runtime={runtime}
									enabled={ownSession}
									key={JSON.stringify([serverUrl, userId, ownSession])}
								>
									<ClientPageDocumentProvider>
										<ClientPageDocumentHost />
										<Outlet />
										{ownSession && <WhatsNew />}
									</ClientPageDocumentProvider>
								</AnalyticsProvider>
							</AuthenticatedShell>
						</BackgroundSubmissionsProvider>
					</AuthenticatedMessages>
				</PluginCatalogProvider>
			</KernelRyotProvider>
		</EntitlementsProvider>
	);
}
