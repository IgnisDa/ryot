import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { formatError } from "@ryot-io/plugin-client-sdk/react";
import {
	Badge,
	Button,
	EmptyState,
	LoadMoreButton,
	RowGroup,
	StatusMessage,
	SwitchRow,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { IntegrationSummary } from "@ryot-io/ryotql-recipes/integrations";
import { Link } from "@tanstack/react-router";
import clsx from "clsx";

import { DemoProtectionMessage } from "#/modules/demo-protection";
import {
	integrationProblem,
	type IntegrationProviderNames,
	integrationSyncLabel,
	integrationTitle,
} from "#/modules/integrations/presentation";
import { integrationLotLabel } from "#/modules/integrations/provider-selection";
import { useIsDesktop } from "#/modules/shell/breakpoint";
import { LoadErrorState } from "#/modules/ui/load-error-state";

export type IntegrationPauseState = {
	readonly paused: boolean;
	readonly isSaving: boolean;
	readonly error: null | Error;
};

export type IntegrationListState =
	| { readonly status: "empty" }
	| { readonly status: "failed" }
	| {
			readonly status: "ready";
			readonly hasMore: boolean;
			readonly integrations: readonly IntegrationSummary[];
	  };

type IntegrationsViewProps = {
	readonly nowMs: number;
	readonly isSyncing: boolean;
	readonly readOnly?: boolean;
	readonly onRetry: () => void;
	readonly isFetching?: boolean;
	readonly onConnect: () => void;
	readonly onSyncAll: () => void;
	readonly syncSucceeded: boolean;
	readonly onShowMore: () => void;
	readonly isFetchingNextPage: boolean;
	readonly state: IntegrationListState;
	readonly syncDetail: string | undefined;
	readonly providerNames: IntegrationProviderNames;
	readonly pause: undefined | IntegrationPauseState;
	readonly onPauseChange: (paused: boolean) => void;
};

export function IntegrationsView(props: IntegrationsViewProps) {
	const buttonWidth = useIsDesktop() ? "auto" : "full";
	const t = useT();
	if (props.state.status === "failed") {
		return (
			<LoadErrorState
				onRetry={props.onRetry}
				title={t(kernelMessage("client.integrations.list.load-failed-title"))}
				detail={t(kernelMessage("client.integrations.list.load-failed-detail"))}
			/>
		);
	}
	const ready = props.state.status === "ready" ? props.state : undefined;
	return (
		<div className="flex flex-col gap-6 pb-4">
			{props.readOnly === true && <DemoProtectionMessage />}
			{props.pause === undefined ? null : (
				<PauseIntegrations
					state={props.pause}
					onChange={props.onPauseChange}
					readOnly={props.readOnly === true}
				/>
			)}
			{ready === undefined ? null : (
				<Button
					type="button"
					variant="primary"
					width={buttonWidth}
					onClick={props.onConnect}
					className="sm:self-start"
					disabled={props.readOnly === true}
				>
					<AppIcon name="plus" className="text-accent-ink" />
					{t(kernelMessage("client.integrations.wizard.title"))}
				</Button>
			)}
			{ready === undefined ? (
				<EmptyState
					icon={<AppIcon size="lg" name="globe" />}
					title={t(kernelMessage("client.integrations.list.empty-title"))}
					action={
						<Button
							type="button"
							variant="primary"
							width={buttonWidth}
							onClick={props.onConnect}
							disabled={props.readOnly === true}
						>
							{t(kernelMessage("client.integrations.wizard.title"))}
						</Button>
					}
				/>
			) : (
				<div className="flex flex-col gap-2">
					<div className="flex items-center justify-between">
						<span className="text-label font-semibold text-text-muted">
							{t(kernelMessage("client.integrations.list.connected"))}
						</span>
						<Button
							type="button"
							variant="secondary"
							onClick={props.onSyncAll}
							disabled={props.readOnly === true || props.isSyncing}
							aria-label={t(kernelMessage("client.integrations.list.sync-all-label"))}
						>
							<AppIcon name="rotate-ccw" className="text-text" />
							{t(
								props.isSyncing
									? kernelMessage("client.integrations.list.syncing")
									: kernelMessage("client.integrations.list.sync-all"),
							)}
						</Button>
					</div>
					{props.syncDetail === undefined ? null : (
						<StatusMessage className="text-body" tone={props.syncSucceeded ? "success" : "error"}>
							{props.syncDetail}
						</StatusMessage>
					)}
					<div>
						{ready.integrations.map((integration, index) => (
							<IntegrationRow
								nowMs={props.nowMs}
								key={integration.id}
								isFirst={index === 0}
								integration={integration}
								providerNames={props.providerNames}
							/>
						))}
					</div>
					{ready.hasMore ? (
						<LoadMoreButton
							type="button"
							variant="ghost"
							onClick={props.onShowMore}
							disabled={props.isFetching}
							isFetchingNextPage={props.isFetchingNextPage}
							label={t(kernelMessage("client.integrations.list.show-more"))}
							className="self-start py-2 text-body font-medium text-accent-text"
							aria-label={t(kernelMessage("client.integrations.list.show-more"))}
						/>
					) : null}
				</div>
			)}
			<Link
				to="/settings/import-data"
				search={{ start: undefined }}
				className="flex items-center gap-1.5 self-start py-1 text-body"
				aria-label={t(kernelMessage("client.integrations.list.import-link"))}
			>
				<span className="text-text-muted">
					{t(kernelMessage("client.integrations.list.import-prompt"))}
				</span>
				<span className="font-medium text-accent-text">
					{t(kernelMessage("client.settings.section.import-data"))}
				</span>
				<AppIcon size="sm" name="arrow-right" className="text-accent-text" />
			</Link>
		</div>
	);
}

function PauseIntegrations(props: {
	readonly readOnly: boolean;
	readonly state: IntegrationPauseState;
	readonly onChange: (paused: boolean) => void;
}) {
	const t = useT();
	return (
		<div className="flex flex-col gap-2">
			<RowGroup>
				<SwitchRow
					onChange={props.onChange}
					checked={props.state.paused}
					disabled={props.readOnly || props.state.isSaving}
					title={t(kernelMessage("client.integrations.list.pause-title"))}
					description={t(kernelMessage("client.integrations.list.pause-detail"))}
				/>
			</RowGroup>
			{props.state.error !== null && (
				<StatusMessage tone="error" className="text-body">
					{formatError(
						t,
						props.state.error,
						kernelMessage("client.integrations.list.pause-failed"),
					)}
				</StatusMessage>
			)}
		</div>
	);
}

function IntegrationRow(props: {
	readonly nowMs: number;
	readonly isFirst: boolean;
	readonly integration: IntegrationSummary;
	readonly providerNames: IntegrationProviderNames;
}) {
	const t = useT();
	const formatters = useFormatters();
	const title = integrationTitle(props.integration, props.providerNames);
	const problem = integrationProblem(props.integration);
	const synced = integrationSyncLabel(formatters, t, props.integration, props.nowMs);
	return (
		<Link
			to="/settings/integrations/$integrationId"
			params={{ integrationId: props.integration.id }}
			aria-label={t(kernelMessage("client.integrations.list.open", { title }))}
			className={clsx(
				"flex items-center gap-3 border-b border-border py-3",
				props.isFirst && "border-t",
			)}
		>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="truncate text-body font-medium text-text">{title}</span>
				{problem === undefined ? null : (
					<>
						<span className="text-label font-medium text-warning">{t(problem.title)}</span>
						<span className="line-clamp-3 text-label text-text-muted">{t(problem.reason)}</span>
					</>
				)}
				{problem !== undefined || synced === undefined ? null : (
					<span className="truncate text-label text-text-muted">{t(synced)}</span>
				)}
			</span>
			{props.integration.isDisabled && !props.integration.health.pausedItself ? (
				<Badge size="sm" variant="warning" className="shrink-0">
					{t(kernelMessage("client.integrations.paused"))}
				</Badge>
			) : null}
			<span className="shrink-0 text-label text-text-muted">
				{t(integrationLotLabel(props.integration.lot))}
			</span>
			<AppIcon name="chevron-right" className="shrink-0 text-text-muted" />
		</Link>
	);
}
