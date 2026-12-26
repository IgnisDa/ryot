import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useSchemaAssetUpload } from "@ryot-io/plugin-client-sdk/react";
import { Button, CopyField, FieldMessage, LoadMoreButton, Notice } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type {
	SchemaFileUpload,
	SchemaFormApi,
	SchemaOAuthConnect,
} from "@ryot-io/plugin-ui-sdk/schema-form";
import { toSchemaFormPayload } from "@ryot-io/plugin-ui-sdk/schema-form";
import type { ImportRunSummary } from "@ryot-io/ryotql-recipes/import-runs";
import { Link } from "@tanstack/react-router";

import { useShareAction } from "#/modules/device/share";
import { IngestionRunReport } from "#/modules/imports/ingestion-run-report";
import { importRunOutcomeLabel } from "#/modules/imports/run-presentation";
import { integrationProblem } from "#/modules/integrations/presentation";
import { SelectedIntegrationReadiness } from "#/modules/integrations/selected-readiness";
import type {
	IntegrationClientDetail,
	IntegrationProviderItem,
} from "#/modules/integrations/service";
import { IntegrationSettingsForm } from "#/modules/integrations/settings-form";
import { useIsDesktop } from "#/modules/shell/breakpoint";
import { formatRelativeTime } from "#/modules/ui/date-time";
import { RunHistory, RunList, RunSummary } from "#/modules/ui/run/run-views";

export function IntegrationDetailView(props: {
	readonly nowMs: number;
	readonly saving: boolean;
	readonly onSave: () => void;
	readonly form: SchemaFormApi;
	readonly onResume: () => void;
	readonly hasMoreRuns: boolean;
	readonly isFetchingRuns: boolean;
	readonly isFetchingNextRuns: boolean;
	readonly onShowOlderRuns: () => void;
	readonly uploadFile: SchemaFileUpload;
	readonly saveDetail: string | undefined;
	readonly connectOAuth: SchemaOAuthConnect;
	readonly runs: readonly ImportRunSummary[];
	readonly integration: IntegrationClientDetail;
	readonly oauthDisabledReason: Text | undefined;
	readonly provider: undefined | IntegrationProviderItem;
}) {
	const buttonWidth = useIsDesktop() ? "auto" : "full";
	const t = useT();
	const uploadAsset = useSchemaAssetUpload();
	const shareAction = useShareAction();
	const { webhookUrl, serverAddress } = props.integration;
	const address = webhookUrl ?? serverAddress;
	const problem = integrationProblem(props.integration);
	return (
		<div className="flex flex-col gap-6 pb-4">
			{problem === undefined && !props.integration.isDisabled ? null : (
				<Notice
					tone="warning"
					icon={<AppIcon name="circle-alert" />}
					title={t(problem?.title ?? kernelMessage("client.integrations.problem.paused"))}
					action={
						props.integration.isDisabled && props.provider !== undefined ? (
							<Button size="sm" loading={props.saving} onClick={props.onResume}>
								{t(kernelMessage("client.integrations.problem.resume"))}
							</Button>
						) : undefined
					}
				>
					{problem === undefined ? null : <p>{t(problem.reason)}</p>}
				</Notice>
			)}
			{address === undefined ? null : (
				<CopyField
					value={address}
					action={shareAction({ url: address })}
					label={t(
						kernelMessage(
							webhookUrl === undefined
								? "client.integrations.detail.server-address"
								: "client.integrations.detail.webhook-url",
						),
					)}
				/>
			)}
			{serverAddress === undefined ? null : (
				<p className="text-body leading-6 text-text-muted">
					{t(kernelMessage("client.integrations.detail.browser-help"))}
				</p>
			)}
			{props.integration.pluginId === null ? (
				<p className="text-body leading-6 text-text-muted">
					{t(kernelMessage("client.integrations.detail.webhook-help"))}
				</p>
			) : null}
			{props.provider === undefined ? (
				<p className="text-body text-text-muted">
					{t(kernelMessage("client.integrations.detail.provider-gone"))}
				</p>
			) : (
				<div className="flex flex-col gap-4">
					<IntegrationSettingsForm
						mode="edit"
						form={props.form}
						provider={props.provider}
						uploadAsset={uploadAsset}
						uploadFile={props.uploadFile}
						connectOAuth={props.connectOAuth}
						oauthDisabledReason={props.oauthDisabledReason}
					/>
					<props.form.Subscribe selector={(state) => state.values.fields}>
						{(values) =>
							props.provider === undefined ? null : (
								<SelectedIntegrationReadiness
									reference={props.provider.reference}
									integrationId={props.integration.id}
									settings={toSchemaFormPayload(props.provider.settingsSchema, values)}
								>
									{() => null}
								</SelectedIntegrationReadiness>
							)
						}
					</props.form.Subscribe>
					{props.saveDetail === undefined ? null : <FieldMessage>{props.saveDetail}</FieldMessage>}
					<Button
						type="button"
						variant="primary"
						width={buttonWidth}
						onClick={props.onSave}
						disabled={props.saving}
						className="sm:self-start"
					>
						{t(
							props.saving
								? kernelMessage("common.status.saving")
								: kernelMessage("common.action.save-changes"),
						)}
					</Button>
				</div>
			)}
			<RunHistory label={t(kernelMessage("client.integrations.detail.recent-runs"))}>
				{props.runs.length === 0 ? (
					<p className="text-body text-text-muted">
						{t(kernelMessage("client.integrations.detail.no-runs"))}
					</p>
				) : (
					<RunList>
						{props.runs.map((run) => (
							<IntegrationRunRow run={run} key={run.id} nowMs={props.nowMs} />
						))}
					</RunList>
				)}
				{props.hasMoreRuns ? (
					<LoadMoreButton
						type="button"
						variant="ghost"
						onClick={props.onShowOlderRuns}
						disabled={props.isFetchingRuns}
						isFetchingNextPage={props.isFetchingNextRuns}
						label={t(kernelMessage("client.integrations.detail.older-runs"))}
						className="self-start py-2 text-body font-medium text-accent-text"
						aria-label={t(kernelMessage("client.integrations.detail.older-runs"))}
						loadingLabel={t(kernelMessage("client.integrations.detail.loading-older"))}
					/>
				) : null}
			</RunHistory>
		</div>
	);
}

function IntegrationRunRow(props: { readonly nowMs: number; readonly run: ImportRunSummary }) {
	const t = useT();
	const formatters = useFormatters();
	return (
		<div>
			<Link
				params={{ runId: props.run.id }}
				to="/settings/import-data/$runId"
				className="flex items-center gap-3 py-3"
			>
				<RunSummary
					status={props.run.status}
					outcome={importRunOutcomeLabel(t, formatters, props.run)}
					caption={formatRelativeTime(formatters, t, props.run.createdAt, props.nowMs)}
				/>
			</Link>
			{props.run.status === "blocked" ||
			props.run.status === "running" ||
			props.run.status === "pending" ||
			props.run.status === "expired" ? (
				<div className="pb-3">
					<IngestionRunReport run={props.run} />
				</div>
			) : null}
		</div>
	);
}
