import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createFileRoute } from "@tanstack/react-router";
import { Effect } from "effect";
import { useState } from "react";

import { PluginArchiveWizard } from "#/modules/plugins/management/archive-wizard";
import {
	type PluginManagementFeedback,
	PluginManagementPanel,
} from "#/modules/plugins/management/panel";
import {
	errorDetail,
	errorDiagnostics,
	type ManagedPluginInstallation,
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
	package: kernelMessage("client.route.settings.plugins.completed-package"),
	install: kernelMessage("client.route.settings.plugins.completed-install"),
	uninstall: kernelMessage("client.route.settings.plugins.completed-uninstall"),
	configure: kernelMessage("client.route.settings.plugins.completed-configure"),
};

const feedbackTarget = (action: PluginManagementAction) =>
	action.kind === "install" || action.kind === "uninstall"
		? undefined
		: action.installation.installationId;

function PluginManagement() {
	const t = useT();
	const query = useRyotQuery(pluginManagementQuery, undefined);
	const mutation = useRyotMutation(pluginManagementMutation);
	const [feedback, setFeedback] = useState<PluginManagementFeedback>();
	const [archive, setArchive] = useState<{ readonly installation?: ManagedPluginInstallation }>();
	const isArchiveOpen = archive !== undefined;

	const run = (action: PluginManagementAction) => {
		setFeedback(undefined);
		const installationId = feedbackTarget(action);
		void Effect.runPromise(
			mutation.mutateEffect(action).pipe(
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
				Effect.catch((error) =>
					Effect.sync(() => {
						if (!isArchiveOpen) {
							setFeedback({
								tone: "error",
								installationId,
								message: t(error.detail),
								diagnostics: error.diagnostics,
							});
						}
					}),
				),
			),
		);
	};

	const openArchive = (installation?: ManagedPluginInstallation) => {
		mutation.reset();
		setFeedback(undefined);
		setArchive(installation === undefined ? {} : { installation });
	};

	const content = (() => {
		if (query.status === "pending") {
			return (
				<StatusMessage tone="pending" className="text-body">
					{t(kernelMessage("client.route.settings.plugins.loading"))}
				</StatusMessage>
			);
		}
		if (query.status === "error") {
			return (
				<p role="alert" className="text-body text-danger">
					{errorDetail(t, query.error)}
				</p>
			);
		}
		return (
			<PluginManagementPanel
				onAction={run}
				feedback={feedback}
				onOpenArchive={openArchive}
				pending={mutation.isPending}
				installations={query.data ?? []}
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
					className="flex min-h-9 items-center gap-1.5 px-3 py-1.5 text-body"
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
			{archive === undefined ? null : (
				<PluginArchiveWizard
					pending={mutation.isPending}
					installation={archive.installation}
					onClose={() => setArchive(undefined)}
					failureDetail={errorDetail(t, mutation.error)}
					failureDiagnostics={errorDiagnostics(mutation.error)}
					onSubmit={(submission) =>
						run(
							archive.installation === undefined
								? { ...submission, kind: "install" }
								: { ...submission, kind: "package", installation: archive.installation },
						)
					}
				/>
			)}
		</SettingsFrame>
	);
}
