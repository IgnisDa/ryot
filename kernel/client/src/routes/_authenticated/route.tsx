import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button } from "@ryot-io/plugin-ui-sdk";
import { createFileRoute, Outlet, useRouter } from "@tanstack/react-router";
import { Effect } from "effect";
import { useEffect, useMemo } from "react";

import { AuthenticatedApi, bindAuthenticatedGroup } from "#/api/authenticated";
import { KernelRyotProvider } from "#/api/ryot-client-provider";
import { AnalyticsProvider } from "#/modules/analytics/provider";
import { rememberDeletionProof } from "#/modules/auth/remote-deletion";
import { protectedRouteGuard } from "#/modules/auth/route-gates";
import { AuthService } from "#/modules/auth/service";
import { EntitlementsProvider } from "#/modules/entitlements/context";
import { loadEntitlements } from "#/modules/entitlements/service";
import { AuthenticatedMessages } from "#/modules/i18n/authenticated-messages";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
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
	beforeLoad: ({ context, location, abortController }) =>
		context.runtime.runPromise(
			protectedRouteGuard(location.href).pipe(
				Effect.map((authenticated) => {
					const login = context.getLogin(authenticated.scope);
					return {
						...authenticated,
						login,
						scope: login.scope,
						ryot: login.client,
						hostServices: login.hostServices,
					};
				}),
			),
			{ signal: abortController.signal },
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
	const title = t(kernelMessage("client.route.authenticated.loading"));
	usePageTitle(title);
	return (
		<main {...mainContentProps} className="grid min-h-dvh place-content-center px-6 text-center">
			<div role="status">
				<h1 className="text-heading font-semibold text-text">{title}</h1>
			</div>
		</main>
	);
}

function AuthenticatedLoadError() {
	const t = useT();
	const router = useRouter();
	const title = t(kernelMessage("client.route.authenticated.load-failed-title"));
	usePageTitle(title);
	return (
		<main
			{...mainContentProps}
			className="grid min-h-dvh place-content-center justify-items-center gap-4 px-6 text-center"
		>
			<div role="alert">
				<h1 className="text-heading font-semibold text-text">{title}</h1>
			</div>
			<Button type="button" variant="primary" onClick={() => void router.invalidate()}>
				{t(kernelMessage("common.action.try-again"))}
			</Button>
		</main>
	);
}

function AuthenticatedLayout() {
	const { catalog, entitlements } = Route.useLoaderData();
	const { i18n, login, scope, runtime } = Route.useRouteContext();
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
		runtime.runFork(rememberDeletionProof(scope).pipe(Effect.ignore), {
			signal: controller.signal,
		});
		return () => controller.abort();
	}, [runtime, ownSession, scope]);
	const loadPluginCatalogs = useMemo(
		() =>
			runtime.runSync(
				Effect.map(
					AuthenticatedApi,
					(api) => (locale: string, catalogVersion: string) =>
						Effect.map(
							bindAuthenticatedGroup(api, "plugins")(scope, (group) =>
								group.messages({
									params: { locale, catalogVersion, clientBuild: import.meta.env.RYOT_VERSION },
								}),
							),
							({ catalogs }) => catalogs,
						),
				),
			),
		[runtime, scope],
	);
	const rememberInterfaceLocale = (preference: null | string) =>
		runtime.runSync(
			Effect.flatMap(ClientStorage, (storage) => storage.setInterfaceLocale(preference)),
		);
	return (
		<EntitlementsProvider entitlements={entitlements}>
			<KernelRyotProvider login={login} key={`${login.id}:${userId}`}>
				<PluginCatalogProvider scope={scope} runtime={runtime} initialCatalog={catalog}>
					<AuthenticatedMessages
						store={i18n}
						load={loadPluginCatalogs}
						fallback={<RestoringSession />}
						canInitializeLocale={ownSession}
						onInterfaceLocale={rememberInterfaceLocale}
					>
						<AuthenticatedShell>
							<AnalyticsProvider
								scope={scope}
								runtime={runtime}
								enabled={ownSession}
								key={JSON.stringify([serverUrl, userId, ownSession])}
							>
								<ClientPageDocumentHost>
									<Outlet />
								</ClientPageDocumentHost>
								{ownSession && <WhatsNew />}
							</AnalyticsProvider>
						</AuthenticatedShell>
					</AuthenticatedMessages>
				</PluginCatalogProvider>
			</KernelRyotProvider>
		</EntitlementsProvider>
	);
}
