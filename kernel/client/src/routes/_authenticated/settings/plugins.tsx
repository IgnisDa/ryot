import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";
import { useState } from "react";

import { useIngestionCatalogRefresh } from "#/modules/plugins/catalog/provider";
import { PluginArchiveWizard } from "#/modules/plugins/management/archive-wizard";
import {
	type PluginManagementFeedback,
	PluginManagementPanel,
} from "#/modules/plugins/management/panel";
import {
	errorDetail,
	type PluginManagementAction,
	pluginManagementMutation,
	pluginManagementQuery,
} from "#/modules/plugins/management/service";
import { SettingsFrame } from "#/modules/settings/settings-frame";

export const Route = createFileRoute("/_authenticated/settings/plugins")({
	component: PluginManagement,
});

const completedStatus: Record<PluginManagementAction["kind"], Message> = {
	state: kernelMessage("client.route.settings.plugins.completed-state"),
	export: kernelMessage("client.route.settings.plugins.completed-export"),
	approve: kernelMessage("client.route.settings.plugins.completed-approve"),
	decline: kernelMessage("client.route.settings.plugins.completed-decline"),
	discard: kernelMessage("client.route.settings.plugins.completed-discard"),
	package: kernelMessage("client.route.settings.plugins.completed-package"),
	install: kernelMessage("client.route.settings.plugins.completed-install"),
	uninstall: kernelMessage("client.route.settings.plugins.completed-uninstall"),
	configure: kernelMessage("client.route.settings.plugins.completed-configure"),
	publisher: kernelMessage("client.route.settings.plugins.completed-publisher"),
};

const feedbackTarget = (action: PluginManagementAction) => {
	if (action.kind === "export") {
		return action.installationId;
	}
	return action.kind === "state" || action.kind === "package" || action.kind === "configure"
		? action.installation.installationId
		: undefined;
};

function PluginManagement() {
	const t = useT();
	const query = useRyotQuery(pluginManagementQuery, undefined);
	const mutation = useRyotMutation(pluginManagementMutation);
	const [feedback, setFeedback] = useState<PluginManagementFeedback>();
	const [archive, setArchive] = useState<{ readonly installationId?: string }>();
	const updating = query.data?.installations.find(
		({ installationId }) => installationId === archive?.installationId,
	);
	const isArchiveOpen =
		archive !== undefined && (archive.installationId === undefined || updating !== undefined);
	useIngestionCatalogRefresh(query.refetch);

	const perform = (action: PluginManagementAction) => {
		setFeedback(undefined);
		const installationId = feedbackTarget(action);
		return mutation.mutateEffect(action).pipe(
			Effect.tap(() =>
				Effect.sync(() => {
					setArchive(undefined);
					setFeedback({
						installationId,
						tone: "success",
						message: t(completedStatus[action.kind]),
					});
					query.refetch();
				}),
			),
			Effect.tapError((error) =>
				Effect.sync(() => {
					if (action.kind === "approve" || action.kind === "decline" || action.kind === "discard") {
						query.refetch();
					}
					if (!isArchiveOpen) {
						setFeedback({
							tone: "error",
							installationId,
							message: t(error.detail),
							diagnostics: error.diagnostics,
							...(action.kind === "publisher" ? { field: "publisher" as const } : {}),
						});
					}
				}),
			),
		);
	};

	const run = (action: PluginManagementAction) =>
		void Effect.runPromise(Effect.ignore(perform(action)));

	const openArchive = (installationId?: string) => {
		mutation.reset();
		setFeedback(undefined);
		setArchive(installationId === undefined ? {} : { installationId });
	};

	const content = (() => {
		if (query.status === "error") {
			return (
				<p role="alert" className="text-body text-danger">
					{errorDetail(t, query.error)}
				</p>
			);
		}
		if (query.data === undefined) {
			return (
				<StatusMessage tone="pending" className="text-body">
					{t(kernelMessage("client.route.settings.plugins.loading"))}
				</StatusMessage>
			);
		}
		return (
			<PluginManagementPanel
				onAction={run}
				feedback={feedback}
				onOpenArchive={openArchive}
				pending={mutation.isPending}
				publisher={query.data.publisher}
				workspaces={query.data.workspaces}
				installations={query.data.installations}
				pendingActivations={query.data.pendingActivations}
			/>
		);
	})();
	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.settings.section.plugins"))}
			actions={
				<Button
					variant="secondary"
					onClick={() => {
						setFeedback(undefined);
						query.refetch();
					}}
				>
					<AppIcon name="rotate-ccw" className="text-text" />
					{t(kernelMessage("common.action.refresh"))}
				</Button>
			}
		>
			{content}
			{isArchiveOpen ? (
				<PluginArchiveWizard
					installation={updating}
					pending={mutation.isPending}
					onClose={() => setArchive(undefined)}
					installations={query.data?.installations ?? []}
					onSubmit={(submission) =>
						perform(
							updating === undefined
								? { ...submission, kind: "install" }
								: { ...submission, kind: "package", installation: updating },
						)
					}
				/>
			) : null}
		</SettingsFrame>
	);
}
