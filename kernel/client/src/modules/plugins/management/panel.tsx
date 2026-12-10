import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import { type Message, stampNamespace } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Badge,
	Button,
	DestructiveConfirmation,
	entitlementActionLabel,
	Notice,
	RowGroup,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { type ReactNode, useRef, useState } from "react";

import { useEntitlement } from "#/modules/entitlements/context";
import {
	ActivationReview,
	REVIEW_NAMESPACE,
	ReviewI18n,
} from "#/modules/plugins/management/activation-review";
import { PluginConfigForm } from "#/modules/plugins/management/config-form";
import { PluginDiagnosticList } from "#/modules/plugins/management/diagnostic-list";
import type {
	ManagedPluginInstallation,
	PendingPluginActivation,
	PluginManagementAction,
} from "#/modules/plugins/management/service";

const healthPresentation: Record<
	Exclude<ManagedPluginInstallation["health"], "ready">,
	{ readonly label: Message; readonly variant: "danger" | "neutral" | "warning" }
> = {
	failed: { variant: "danger", label: kernelMessage("client.plugins.health.failed") },
	installing: { variant: "neutral", label: kernelMessage("client.plugins.health.installing") },
	incompatible: { variant: "warning", label: kernelMessage("client.plugins.health.incompatible") },
	"needs-configuration": {
		variant: "warning",
		label: kernelMessage("client.plugins.health.needs-configuration"),
	},
};

const incompatibilityDetails: Record<
	NonNullable<ManagedPluginInstallation["incompatibilityReason"]>,
	Message
> = {
	"rebuild-required": kernelMessage("client.plugins.panel.rebuild-required"),
	"package-identity-conflict": kernelMessage("client.plugins.panel.quarantined"),
	"ryot-upgrade-required": kernelMessage("client.plugins.panel.ryot-upgrade-required"),
};

const compactButtonClassName = "min-h-9 px-3 py-1.5 text-body";

export type PluginManagementFeedback = {
	readonly message: Text;
	readonly tone: "error" | "success";
	readonly installationId: string | undefined;
	readonly diagnostics?: readonly PluginDiagnostic[];
};

type InstallationProps = {
	readonly pending: boolean;
	readonly installation: ManagedPluginInstallation;
	readonly feedback: undefined | PluginManagementFeedback;
	readonly onAction: (action: PluginManagementAction) => void;
	readonly onOpenArchive: (installation: ManagedPluginInstallation) => void;
};

export function PluginManagementPanel(props: {
	readonly pending: boolean;
	readonly feedback: undefined | PluginManagementFeedback;
	readonly onAction: (action: PluginManagementAction) => void;
	readonly installations: readonly ManagedPluginInstallation[];
	readonly pendingActivations: readonly PendingPluginActivation[];
	readonly onOpenArchive: (installation?: ManagedPluginInstallation) => void;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	return (
		<div className="flex flex-col gap-6 pb-4">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<p className="text-body leading-6 text-text-muted">
					{t(kernelMessage("client.plugins.panel.intro"))}
				</p>
				<Button
					variant="primary"
					disabled={props.pending || !pro}
					onClick={() => props.onOpenArchive()}
					className={clsx(compactButtonClassName, "flex shrink-0 items-center gap-1.5 self-start")}
				>
					<AppIcon name="plus" />
					{entitlementActionLabel(
						t,
						t(kernelMessage("client.plugins.archive.install")),
						"pro",
						pro,
					)}
				</Button>
			</div>
			<Feedback
				feedback={props.feedback?.installationId === undefined ? props.feedback : undefined}
			/>
			{props.pendingActivations.length === 0 ? null : (
				<section className="flex flex-col gap-2">
					<h2 className="text-label font-semibold text-text-muted">
						{t(kernelMessage("client.plugins.pending.title"))}
					</h2>
					<div className="flex flex-col divide-y divide-border">
						{props.pendingActivations.map((activation) => (
							<PendingActivationReview
								key={activation.id}
								activation={activation}
								pending={props.pending}
								onAction={props.onAction}
								installations={props.installations}
							/>
						))}
					</div>
				</section>
			)}
			{props.installations.length === 0 ? (
				<p className="text-body text-text-muted">{t(kernelMessage("client.plugins.panel.none"))}</p>
			) : (
				<RowGroup>
					{props.installations.map((installation) => (
						<InstallationCard
							pending={props.pending}
							onAction={props.onAction}
							installation={installation}
							key={installation.installationId}
							onOpenArchive={props.onOpenArchive}
							feedback={
								props.feedback?.installationId === installation.installationId
									? props.feedback
									: undefined
							}
						/>
					))}
				</RowGroup>
			)}
		</div>
	);
}

function DetailsSection(props: { readonly title: string; readonly children: ReactNode }) {
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-label font-semibold text-text-muted">{props.title}</h3>
			{props.children}
		</section>
	);
}

function Feedback(props: { readonly feedback: undefined | PluginManagementFeedback }) {
	return props.feedback === undefined ? null : (
		<div className="flex flex-col gap-2">
			<StatusMessage className="text-body" tone={props.feedback.tone}>
				{props.feedback.message}
			</StatusMessage>
			<PluginDiagnosticList diagnostics={props.feedback.diagnostics ?? []} />
		</div>
	);
}

function PendingActivationReview(props: {
	readonly pending: boolean;
	readonly activation: PendingPluginActivation;
	readonly onAction: (action: PluginManagementAction) => void;
	readonly installations: readonly ManagedPluginInstallation[];
}) {
	const { activation } = props;
	const installation = props.installations.find(({ pluginId }) => pluginId === activation.pluginId);
	return (
		<div className="flex flex-col gap-4 py-4 first:pt-0 last:pb-0">
			<ReviewI18n review={activation.review}>
				<ReviewedPlugin installation={installation} metadata={activation.review.metadata} />
				<PendingActivationDetails {...props} isUpdate={installation !== undefined} />
			</ReviewI18n>
		</div>
	);
}

function ReviewedPlugin(props: {
	readonly installation: undefined | ManagedPluginInstallation;
	readonly metadata: PendingPluginActivation["review"]["metadata"];
}) {
	const t = useT();
	const { metadata } = props;
	return (
		<div className="flex items-center gap-3">
			<AppIcon size="lg" name={metadata.icon} className="shrink-0 text-text-muted" />
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="truncate text-body font-medium text-text">
					{t(stampNamespace(REVIEW_NAMESPACE, metadata.name))}
				</span>
				<span className="truncate text-label text-text-muted">
					{t(
						props.installation === undefined
							? kernelMessage("client.plugins.version", { version: metadata.version })
							: kernelMessage("client.plugins.version-change", {
									to: metadata.version,
									from: props.installation.version,
								}),
					)}
				</span>
			</span>
		</div>
	);
}

function PendingActivationDetails(props: {
	readonly pending: boolean;
	readonly isUpdate: boolean;
	readonly activation: PendingPluginActivation;
	readonly onAction: (action: PluginManagementAction) => void;
	readonly installations: readonly ManagedPluginInstallation[];
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const { activation } = props;
	const name = t(stampNamespace(REVIEW_NAMESPACE, activation.review.metadata.name));
	return (
		<>
			{activation.source === "rebuild" ? (
				<p className="text-body text-text-muted">
					{t(kernelMessage("client.plugins.pending.rebuild"))}
				</p>
			) : null}
			<ActivationReview
				isUpdate={props.isUpdate}
				review={activation.review}
				installations={props.installations}
			/>
			<div className="flex flex-wrap gap-2">
				<Button
					variant="primary"
					disabled={props.pending || !pro}
					className={compactButtonClassName}
					onClick={() => props.onAction({ activation, kind: "approve" })}
					aria-label={entitlementActionLabel(
						t,
						t(kernelMessage("client.plugins.pending.approve-named", { name })),
						"pro",
						pro,
					)}
				>
					{entitlementActionLabel(
						t,
						t(kernelMessage("client.plugins.pending.approve")),
						"pro",
						pro,
					)}
				</Button>
				<Button
					variant="secondary"
					disabled={props.pending || !pro}
					className={compactButtonClassName}
					onClick={() => props.onAction({ activation, kind: "decline" })}
					aria-label={t(kernelMessage("client.plugins.pending.decline-named", { name }))}
				>
					{t(kernelMessage("client.plugins.pending.decline"))}
				</Button>
			</div>
		</>
	);
}

function InstallationCard(props: InstallationProps) {
	const t = useT();
	const installation = props.installation;
	const health =
		installation.health === "ready" ? undefined : healthPresentation[installation.health];
	return (
		<details className="group">
			<summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
				<AppIcon
					size="lg"
					name={installation.icon}
					className={clsx("shrink-0 text-text-muted", installation.isHidden && "opacity-60")}
				/>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="truncate text-body font-medium text-text">{t(installation.name)}</span>
					<span className="truncate text-label text-text-muted">
						{t(
							installation.scope === "system"
								? kernelMessage("client.plugins.version-built-in", {
										version: installation.version,
									})
								: kernelMessage("client.plugins.version", { version: installation.version }),
						)}
					</span>
				</span>
				{installation.isHidden ? (
					<Badge size="sm" variant="neutral" className="hidden shrink-0 sm:inline-flex">
						{t(kernelMessage("client.plugins.hidden"))}
					</Badge>
				) : null}
				{health === undefined ? null : (
					<Badge size="sm" className="shrink-0" variant={health.variant}>
						{t(health.label)}
					</Badge>
				)}
				{installation.needsUpdate ? (
					<Badge size="sm" variant="warning" className="shrink-0">
						{t(kernelMessage("client.plugins.needs-update"))}
					</Badge>
				) : null}
				<AppIcon
					name="chevron-down"
					className="shrink-0 text-text-subtle transition-transform group-open:rotate-180"
				/>
			</summary>
			<InstallationDetails
				pending={props.pending}
				feedback={props.feedback}
				onAction={props.onAction}
				installation={installation}
				onOpenArchive={props.onOpenArchive}
			/>
		</details>
	);
}

function InstallationDetails(props: InstallationProps) {
	const t = useT();
	const installation = props.installation;
	const pro = useEntitlement("pro");
	const [confirmRemoval, setConfirmRemoval] = useState(false);
	const uninstallTrigger = useRef<HTMLButtonElement>(null);
	const technicalDetails = [
		[t(kernelMessage("client.plugins.panel.technical.plugin-id")), installation.pluginId],
		[t(kernelMessage("client.plugins.panel.technical.package-id")), installation.packageId],
		[t(kernelMessage("client.plugins.panel.technical.version")), installation.version],
		[
			t(kernelMessage("client.plugins.panel.technical.installation-id")),
			installation.installationId,
		],
		[t(kernelMessage("client.plugins.panel.technical.revision-id")), installation.activeRevisionId],
		[t(kernelMessage("client.plugins.panel.technical.content-hash")), installation.contentHash],
		[
			t(kernelMessage("client.plugins.panel.technical.visibility")),
			t(
				installation.isHidden
					? kernelMessage("client.plugins.hidden")
					: kernelMessage("client.plugins.panel.shown"),
			),
		],
		[
			t(kernelMessage("client.plugins.panel.technical.initialization")),
			t(
				installation.isInitialized
					? kernelMessage("client.plugins.panel.completed")
					: kernelMessage("client.plugins.panel.not-completed"),
			),
		],
		...(installation.incompatibilityReason === null
			? []
			: [
					[
						t(kernelMessage("client.plugins.panel.technical.incompatibility")),
						installation.incompatibilityReason,
					],
				]),
	];
	return (
		<div className="flex flex-col gap-5 border-t border-border px-4 py-4">
			<Feedback feedback={props.feedback} />
			{installation.healthReason === null &&
			installation.incompatibilityReason === null &&
			!installation.needsUpdate ? null : (
				<Notice tone="warning" icon={<AppIcon name="circle-alert" />}>
					<div className="flex flex-col gap-1">
						{installation.healthReason === null ? null : <p>{installation.healthReason}</p>}
						{installation.incompatibilityReason === null ? null : (
							<p className="text-text-muted">
								{t(incompatibilityDetails[installation.incompatibilityReason])}
							</p>
						)}
						{installation.needsUpdate ? (
							<p>{t(kernelMessage("client.plugins.panel.needs-update"))}</p>
						) : null}
					</div>
				</Notice>
			)}
			<div className="flex flex-wrap items-center gap-2">
				{installation.isHidden || installation.health !== "ready" ? (
					<Button
						disabled={props.pending}
						className={compactButtonClassName}
						onClick={() => props.onAction({ installation, kind: "state", isHidden: false })}
					>
						{t(
							installation.health === "ready"
								? kernelMessage("client.plugins.panel.show")
								: kernelMessage("client.plugins.panel.re-enable"),
						)}
					</Button>
				) : null}
				{installation.isHidden ? null : (
					<Button
						variant="secondary"
						disabled={props.pending}
						className={compactButtonClassName}
						onClick={() => props.onAction({ installation, kind: "state", isHidden: true })}
					>
						{t(kernelMessage("client.plugins.panel.hide"))}
					</Button>
				)}
				<a
					className="flex items-center gap-1 px-2 py-1.5 text-body font-medium text-accent-text"
					href={`/settings/plugin-preferences/${encodeURIComponent(installation.installationId)}`}
				>
					{t(kernelMessage("client.plugins.panel.preferences"))}
					<AppIcon size="sm" name="arrow-right" />
				</a>
				<a
					href="/settings/backups"
					className="flex items-center gap-1 px-2 py-1.5 text-body font-medium text-accent-text"
				>
					{t(kernelMessage("client.plugins.panel.backup"))}
					<AppIcon size="sm" name="arrow-right" />
				</a>
			</div>
			{installation.scope === "user" ? (
				<>
					{Object.keys(installation.configSchema.fields).length === 0 ? null : (
						<DetailsSection title={t(kernelMessage("client.plugins.panel.configuration"))}>
							<PluginConfigForm
								pending={props.pending}
								stored={installation.config}
								schema={installation.configSchema}
								submitClassName={compactButtonClassName}
								pendingLabel={t(kernelMessage("common.status.saving"))}
								submitLabel={t(kernelMessage("client.plugins.panel.save-configuration"))}
								onSubmit={(config) => props.onAction({ config, installation, kind: "configure" })}
								seedKey={`${installation.installationId}:${installation.contentHash}:${JSON.stringify(installation.config)}`}
							/>
						</DetailsSection>
					)}
					<DetailsSection title={t(kernelMessage("client.plugins.panel.package"))}>
						<div className="flex flex-wrap gap-2">
							<Button
								type="button"
								disabled={props.pending || !pro}
								className={compactButtonClassName}
								onClick={() => props.onOpenArchive(installation)}
							>
								{entitlementActionLabel(
									t,
									t(kernelMessage("client.plugins.panel.update-package")),
									"pro",
									pro,
								)}
							</Button>
							<Button
								type="button"
								variant="secondary"
								ref={uninstallTrigger}
								disabled={props.pending}
								onClick={() => setConfirmRemoval(true)}
								className={clsx(compactButtonClassName, "text-danger")}
							>
								{t(kernelMessage("client.plugins.panel.uninstall"))}
							</Button>
						</div>
					</DetailsSection>
				</>
			) : (
				<p className="text-label text-text-muted">
					{t(kernelMessage("client.plugins.panel.system-note"))}
				</p>
			)}
			<DetailsSection title={t(kernelMessage("client.plugins.panel.technical"))}>
				<dl className="grid gap-x-4 gap-y-2 text-label sm:grid-cols-[max-content_minmax(0,1fr)]">
					{technicalDetails.map(([name, value]) => (
						<div key={name} className="contents">
							<dt className="text-text-muted">{name}</dt>
							<dd className="mb-1 break-all font-mono text-text sm:mb-0">{value}</dd>
						</div>
					))}
				</dl>
			</DetailsSection>
			{confirmRemoval ? (
				<DestructiveConfirmation
					pending={props.pending}
					errorMessage={undefined}
					triggerRef={uninstallTrigger}
					onClose={() => setConfirmRemoval(false)}
					detail={t(kernelMessage("client.plugins.panel.uninstall-detail"))}
					pendingLabel={t(kernelMessage("client.plugins.panel.uninstalling"))}
					actionLabel={t(kernelMessage("client.plugins.panel.uninstall-action"))}
					title={t(
						kernelMessage("client.plugins.panel.uninstall-title", { name: t(installation.name) }),
					)}
					onConfirm={() => {
						props.onAction({ installation, kind: "uninstall" });
						setConfirmRemoval(false);
					}}
				/>
			) : null}
		</div>
	);
}
