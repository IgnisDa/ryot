import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Card } from "@ryot-io/plugin-ui-sdk";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import clsx from "clsx";
import { Effect } from "effect";
import { useEffect, useRef, useState } from "react";

import type { ServerOrigin } from "#/api/origin";
import { InstanceAdminContext } from "#/modules/instance-admin/context";
import { InstanceAdminSessionService } from "#/modules/instance-admin/session";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { SplitPage } from "#/modules/ui/standalone-page";
import type { ClientRuntime } from "#/runtime";

const sections = [
	{
		icon: "users",
		path: "/instance-admin/users",
		label: kernelMessage("client.instance-admin.users.title"),
	},
	{
		icon: "flag",
		path: "/instance-admin/reports",
		label: kernelMessage("client.instance-admin.reports.title"),
	},
	{
		icon: "clipboard-list",
		path: "/instance-admin/migration-report",
		label: kernelMessage("client.instance-admin.migration-report.title"),
	},
	{
		icon: "file-text",
		path: "/instance-admin/logs",
		label: kernelMessage("client.instance-admin.logs.title"),
	},
] as const;

type InstanceAdminShellProps = { readonly server: ServerOrigin; readonly runtime: ClientRuntime };

export function InstanceAdminShell({ server, runtime }: InstanceAdminShellProps) {
	const sessionService = runtime.runSync(InstanceAdminSessionService);
	const sessionIdRef = useRef<string>(null);
	const [sessionId, setSessionId] = useState<string>();
	const [tokenGateError, setTokenGateError] = useState<Message>();

	function clearSession() {
		const current = sessionIdRef.current;
		sessionIdRef.current = null;
		setSessionId(undefined);
		if (current !== null) {
			runtime.runSync(sessionService.clear(current));
		}
	}
	function lock() {
		clearSession();
		setTokenGateError(undefined);
	}
	function unauthorized() {
		clearSession();
		setTokenGateError(kernelMessage("client.instance-admin.shell.invalid-token"));
	}

	useEffect(
		() => () => {
			const current = sessionIdRef.current;
			if (current !== null) {
				runtime.runSync(sessionService.clear(current));
			}
		},
		[runtime, sessionService],
	);

	if (sessionId === undefined) {
		return (
			<InstanceAdminTokenGate
				server={server}
				runtime={runtime}
				initialError={tokenGateError}
				onUnlock={(nextSessionId) => {
					sessionIdRef.current = nextSessionId;
					setSessionId(nextSessionId);
				}}
			/>
		);
	}

	return (
		// The provider only exists for one unlocked session and is removed when it changes.
		// eslint-disable-next-line react/jsx-no-constructed-context-values
		<InstanceAdminContext.Provider value={{ lock, sessionId, unauthorized }}>
			<InstanceAdminWorkspace onLock={lock} />
		</InstanceAdminContext.Provider>
	);
}

function InstanceAdminTokenGate(props: {
	readonly server: ServerOrigin;
	readonly initialError?: Message;
	readonly runtime: ClientRuntime;
	readonly onUnlock: (sessionId: string) => void;
}) {
	const t = useT();
	usePageTitle(t(kernelMessage("client.instance-admin.shell.title")));
	const sessionService = props.runtime.runSync(InstanceAdminSessionService);
	const [error, setError] = useState(props.initialError);
	const form = useAppForm({
		defaultValues: { token: "" },
		onSubmit: ({ value }) => {
			setError(undefined);
			return props.runtime.runPromise(
				sessionService
					.create(props.server, value.token.trim())
					.pipe(
						Effect.matchCause({
							onSuccess: (sessionId) => props.onUnlock(sessionId),
							onFailure: () => setError(kernelMessage("client.instance-admin.shell.start-failed")),
						}),
					),
			);
		},
	});

	return (
		<SplitPage
			titleId="instance-admin-title"
			title={t(kernelMessage("client.instance-admin.shell.title"))}
			intro={t(
				kernelMessage("client.instance-admin.shell.token-help", {
					host: new URL(props.server).host,
				}),
			)}
		>
			<Card padding="lg">
				<a
					href="/settings/administration"
					className="mb-4 inline-flex items-center gap-1.5 text-body font-medium text-accent-text hover:underline"
				>
					<AppIcon size="sm" name="chevron-left" />
					{t(kernelMessage("client.instance-admin.shell.back"))}
				</a>
				<Form
					form={form}
					className="grid gap-4"
					label={t(kernelMessage("client.instance-admin.shell.title"))}
				>
					<form.Field
						name="token"
						validators={[
							{
								triggers: ["change", "blur"],
								run: ({ value }) =>
									value.trim() === ""
										? t(kernelMessage("client.instance-admin.shell.token-required"))
										: undefined,
							},
						]}
					>
						{(field) => (
							<field.TextField
								autoFocus
								type="password"
								autoComplete="off"
								className="w-full"
								onInput={() => setError(undefined)}
								error={error === undefined ? undefined : t(error)}
								label={t(kernelMessage("client.instance-admin.shell.token-label"))}
							/>
						)}
					</form.Field>
					<form.Subscribe selector={(state) => state.isSubmitting}>
						{(submitting) => (
							<form.SubmitButton className="w-full">
								{t(
									kernelMessage(
										submitting
											? "client.instance-admin.shell.unlocking"
											: "client.instance-admin.shell.unlock",
									),
								)}
							</form.SubmitButton>
						)}
					</form.Subscribe>
				</Form>
			</Card>
		</SplitPage>
	);
}

function InstanceAdminWorkspace({ onLock }: { readonly onLock: () => void }) {
	const t = useT();
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const active = sections.find((section) => section.path === pathname) ?? sections[0];
	usePageTitle(t(active.label));

	return (
		<div className="flex min-h-dvh bg-bg text-text">
			<aside
				data-testid="instance-admin-sidebar"
				className="hidden w-64 shrink-0 flex-col border-r border-border bg-surface px-4 py-6 md:flex"
			>
				<Link
					to="/settings/administration"
					className="mb-8 flex min-h-11 items-center gap-2 px-3 text-body text-text-muted"
				>
					<AppIcon name="chevron-left" />
					{t(kernelMessage("client.instance-admin.shell.back"))}
				</Link>
				<p className="px-3 text-heading font-semibold">
					{t(kernelMessage("client.instance-admin.shell.title"))}
				</p>
				<nav
					className="mt-6 flex flex-col gap-1"
					aria-label={t(kernelMessage("client.instance-admin.shell.sections"))}
				>
					{sections.map((section) => (
						<Link
							to={section.path}
							key={section.path}
							aria-current={section === active ? "page" : undefined}
							className={clsx(
								"flex min-h-11 items-center gap-3 rounded-lg px-3 text-body text-text-muted",
								section === active && "bg-nav-indicator text-text",
							)}
						>
							<AppIcon name={section.icon} />
							{t(section.label)}
						</Link>
					))}
				</nav>
			</aside>
			<div className="min-w-0 flex-1">
				<header className="flex min-h-16 items-center gap-2 border-b border-border bg-surface px-3 pt-[env(safe-area-inset-top)] md:px-6">
					<Link
						to="/settings/administration"
						className="flex size-11 items-center justify-center md:hidden"
						aria-label={t(kernelMessage("client.instance-admin.shell.back"))}
					>
						<AppIcon size="lg" name="chevron-left" />
					</Link>
					<div className="min-w-0 flex-1" />
					<Button type="button" variant="ghost" onClick={onLock}>
						<span className="flex items-center gap-2">
							<AppIcon name="lock" /> {t(kernelMessage("client.instance-admin.shell.lock"))}
						</span>
					</Button>
				</header>
				<nav
					aria-label={t(kernelMessage("client.instance-admin.shell.compact-sections"))}
					className="flex gap-1 overflow-x-auto border-b border-border bg-surface px-3 py-2 md:hidden"
				>
					{sections.map((section) => (
						<button
							type="button"
							key={section.path}
							aria-current={section === active ? "page" : undefined}
							onClick={() => void navigate({ replace: true, to: section.path })}
							className={clsx(
								"shrink-0 rounded-lg px-3 py-2 text-body text-text-muted",
								section === active && "bg-nav-indicator text-text",
							)}
						>
							{t(section.label)}
						</button>
					))}
				</nav>
				<main {...mainContentProps} className="p-5 md:p-8">
					<Outlet />
				</main>
			</div>
		</div>
	);
}
