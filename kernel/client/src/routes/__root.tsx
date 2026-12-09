// oxlint-disable-next-line import/no-unassigned-import
import "#/styles/index.css";
import { OverlayBackProvider } from "@ryot-io/plugin-ui-sdk";
import { createRootRouteWithContext, Outlet, redirect } from "@tanstack/react-router";
import { Effect } from "effect";

import type { KernelRyotClientStore } from "#/api/ryot-client";
import { DeviceLifecycle } from "#/modules/device/lifecycle";
import { KernelI18nProvider } from "#/modules/i18n/provider";
import type { I18nStore } from "#/modules/i18n/store";
import type { BackInterceptors } from "#/modules/navigation/back-interceptors";
import { MainViewProvider } from "#/modules/navigation/main-view";
import { isNativePlatform } from "#/modules/navigation/native-navigation";
import { PageTitleProvider } from "#/modules/navigation/page-title";
import { SkipToContentLink } from "#/modules/navigation/skip-link";
import { ServerService } from "#/modules/server/service";
import { ThemeController } from "#/modules/theme/controller";
import type { ThemeStore } from "#/modules/theme/store";
import type { ClientRuntime } from "#/runtime";

export type RouterContext = {
	readonly i18n: I18nStore;
	readonly theme: ThemeStore;
	readonly runtime: ClientRuntime;
	readonly hostedOAuthQuery: () => string;
	readonly ryotClients: KernelRyotClientStore;
	readonly backInterceptors: BackInterceptors;
};

export const Route = createRootRouteWithContext<RouterContext>()({
	component: RootComponent,
	beforeLoad: ({ context, location }) =>
		isNativePlatform() && location.pathname !== "/update-required"
			? context.runtime.runPromise(
					Effect.gen(function* () {
						const server = yield* Effect.flatMap(ServerService, (service) => service.selected);
						if (server === null) {
							return;
						}
						const compatibility = yield* Effect.flatMap(ServerService, (service) =>
							service.compatibility(server),
						).pipe(Effect.orElseSucceed(() => undefined));
						if (compatibility !== undefined && compatibility.code !== "compatible") {
							throw redirect({
								replace: true,
								to: "/update-required",
								search: { redirect: location.href },
							});
						}
					}),
				)
			: undefined,
});

function RootComponent() {
	const { i18n, theme, runtime, backInterceptors } = Route.useRouteContext();
	return (
		<KernelI18nProvider store={i18n}>
			<OverlayBackProvider adapter={backInterceptors}>
				<PageTitleProvider>
					<DeviceLifecycle runtime={runtime} />
					<SkipToContentLink />
					<ThemeController theme={theme} runtime={runtime} />
					<MainViewProvider>
						<Outlet />
					</MainViewProvider>
				</PageTitleProvider>
			</OverlayBackProvider>
		</KernelI18nProvider>
	);
}
