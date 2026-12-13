import type { AppProfile } from "@ryot-io/contract/modules/applications/profiles";
import { useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, buttonClassName, Menu, Skeleton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useEffect } from "react";

import { readAppId } from "#/api/application-id";
import { directoryQuery, launchHref } from "#/modules/applications/profiles";
import { appManifest, installAppManifest } from "#/modules/shell/app-manifest";
import type { ThemeStore } from "#/modules/theme/store";

const MANAGE_APPS_HREF = "/applications";

export type ActiveApp =
	| { readonly status: "loading" }
	| { readonly status: "missing" }
	| { readonly status: "error"; readonly retry: () => void }
	| { readonly status: "ready"; readonly app: AppProfile; readonly apps: readonly AppProfile[] };

export const resolveActiveApp = (
	selectedId: null | string,
	directory: {
		readonly status: string;
		readonly refetch: () => void;
		readonly data: undefined | { readonly apps: readonly AppProfile[] };
	},
): ActiveApp => {
	if (directory.data === undefined) {
		if (directory.status !== "error") {
			return { status: "loading" };
		}
		return selectedId === null
			? { status: "error", retry: directory.refetch }
			: { status: "missing" };
	}
	const apps = directory.data.apps;
	const app = apps.find((candidate) =>
		selectedId === null ? candidate.isDefault : candidate.id === selectedId,
	);
	return app === undefined ? { status: "missing" } : { app, apps, status: "ready" };
};

export function MissingAppNotice() {
	const t = useT();
	return (
		<aside
			role="alert"
			data-testid="missing-app-notice"
			className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-warning-soft px-4 py-2 text-body text-warning"
		>
			<p>{t(kernelMessage("client.app-switcher.missing"))}</p>
			<span className="flex flex-wrap gap-2">
				<a href="/home" className={buttonClassName("secondary", "sm")}>
					{t(kernelMessage("client.app-switcher.go-home"))}
				</a>
				<a href={MANAGE_APPS_HREF} className={buttonClassName("ghost", "sm")}>
					{t(kernelMessage("client.app-switcher.manage"))}
				</a>
			</span>
		</aside>
	);
}

export function useActiveApp(theme: ThemeStore): ActiveApp {
	const directory = useRyotQuery(directoryQuery);
	const active = resolveActiveApp(readAppId(), directory);
	const app = active.status === "ready" ? active.app : null;
	const apps = active.status === "ready" ? active.apps : null;
	const appTheme = app?.theme ?? "inherit";
	useEffect(() => {
		theme.setOverride(appTheme === "inherit" ? null : appTheme);
		return () => theme.setOverride(null);
	}, [appTheme, theme]);
	useEffect(
		() =>
			app === null || apps === null
				? undefined
				: installAppManifest(document.head, appManifest(window.location.origin, app, apps)),
		[app, apps],
	);
	return active;
}

export const hasOtherApps = (active: ActiveApp) =>
	active.status !== "ready" || active.apps.length > 1;

export function ManageAppsLink() {
	const t = useT();
	return (
		<a
			href={MANAGE_APPS_HREF}
			className="flex min-h-8 items-center gap-2.5 self-start rounded-md px-2.5 text-label text-text-subtle transition-colors duration-100 hover:bg-hover hover:text-text motion-reduce:transition-none"
		>
			<AppIcon size="sm" name="sliders-horizontal" />
			{t(kernelMessage("client.app-switcher.manage"))}
		</a>
	);
}

export function AppSwitcher(props: {
	readonly active: ActiveApp;
	readonly onLaunch: (href: string) => void;
}) {
	const t = useT();
	const active = props.active;
	if (active.status === "loading") {
		return <Skeleton className="h-9" />;
	}
	if (active.status === "missing") {
		return null;
	}
	if (active.status === "error") {
		return (
			<div className="flex flex-col items-start gap-1 px-1">
				<p role="alert" className="px-1 text-label text-text-muted">
					{t(kernelMessage("client.app-switcher.load-failed"))}
				</p>
				<Button size="sm" variant="ghost" onClick={active.retry}>
					{t(kernelMessage("common.action.try-again"))}
				</Button>
			</div>
		);
	}
	return (
		<Menu
			align="start"
			matchTriggerWidth
			label={t(kernelMessage("client.app-switcher.label"))}
			items={[
				...active.apps.map((app) => ({
					key: app.id,
					label: Text(app.name),
					checked: app.id === active.app.id,
					onSelect: () => props.onLaunch(launchHref(app)),
				})),
				{
					key: "manage",
					icon: "sliders-horizontal",
					onSelect: () => props.onLaunch(MANAGE_APPS_HREF),
					label: t(kernelMessage("client.app-switcher.manage")),
				},
			]}
			trigger={
				<button
					type="button"
					aria-label={t(kernelMessage("client.app-switcher.trigger", { name: active.app.name }))}
					className="flex h-9 w-full items-center gap-2 rounded-md px-2.5 text-left transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
				>
					<span className="min-w-0 flex-1 truncate text-heading font-semibold text-text">
						{active.app.name}
					</span>
					<AppIcon name="chevron-down" className="shrink-0 text-text-subtle" />
				</button>
			}
		/>
	);
}
