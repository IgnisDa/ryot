import { REVIEW_NAMESPACE } from "@ryot-io/contract/modules/plugins/activation-review";
import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginPackageSegment } from "@ryot-io/contract/schema/brands";
import { registerCatalog } from "@ryot-io/i18n/catalog";
import { type Message, stampNamespace } from "@ryot-io/i18n/message";
import { I18nProvider, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Badge,
	Button,
	buttonClassName,
	DestructiveConfirmation,
	entitlementActionLabel,
	Field,
	Notice,
	Row,
	RowGroup,
	StatusMessage,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { PluginPublisher } from "@ryot-io/ryotql-recipes/plugin-drafts";
import clsx from "clsx";
import { Schema } from "effect";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { ReportContentDialog } from "#/modules/content-reports/report-dialog";
import { useEntitlement } from "#/modules/entitlements/context";
import { useI18nSnapshot } from "#/modules/i18n/provider";
import { pluginDraftPreviewHref } from "#/modules/plugins/catalog/location";
import {
	ActivationReview,
	ReviewedPlugin,
	ReviewI18n,
} from "#/modules/plugins/management/activation-review";
import { PluginConfigForm } from "#/modules/plugins/management/config-form";
import { PluginDiagnosticList } from "#/modules/plugins/management/diagnostic-list";
import type {
	ManagedPluginInstallation,
	PendingPluginActivation,
	PluginDraft,
	PluginManagementAction,
} from "#/modules/plugins/management/service";
import { PluginSourceDialog } from "#/modules/plugins/management/source-view";

const isPublisher = Schema.is(PluginPackageSegment);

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

const draftStates = {
	waiting: { variant: "warning", label: kernelMessage("client.plugins.pending.title") },
	failed: { variant: "danger", label: kernelMessage("client.plugins.draft.build-failed") },
	inactive: { variant: "neutral", label: kernelMessage("client.plugins.draft.not-active") },
} as const;

/** The state of a workspace's draft that differs from what the plugin runs, if any. */
const draftState = (
	workspace: undefined | PluginDraft,
	pendingActivations: readonly PendingPluginActivation[],
) => {
	if (workspace === undefined) {
		return undefined;
	}
	if (workspace.build.status === "failed") {
		return draftStates.failed;
	}
	if (pendingActivations.some(({ pluginId }) => pluginId === workspace.pluginId)) {
		return draftStates.waiting;
	}
	return workspace.build.status === "built" && !workspace.build.isActive
		? draftStates.inactive
		: undefined;
};

/** Where a built draft that differs from the active revision opens its preview, if it has one. */
const draftPreview = ({ build }: PluginDraft) =>
	build.status === "built" && !build.isActive && build.preview !== null
		? pluginDraftPreviewHref(build.preview, { path: "/", search: "" })
		: undefined;

export type PluginManagementFeedback = {
	readonly message: Text;
	readonly field?: "publisher";
	readonly tone: "error" | "success";
	readonly installationId: string | undefined;
	readonly diagnostics?: readonly PluginDiagnostic[];
};

type InstallationProps = {
	readonly pending: boolean;
	readonly workspace: undefined | PluginDraft;
	readonly installation: ManagedPluginInstallation;
	readonly feedback: undefined | PluginManagementFeedback;
	readonly onAction: (action: PluginManagementAction) => void;
	readonly pendingActivations: readonly PendingPluginActivation[];
	readonly onOpenArchive: (installation: ManagedPluginInstallation) => void;
};

export function PluginManagementPanel(props: {
	readonly pending: boolean;
	readonly publisher: PluginPublisher;
	readonly workspaces: readonly PluginDraft[];
	readonly feedback: undefined | PluginManagementFeedback;
	readonly onAction: (action: PluginManagementAction) => void;
	readonly installations: readonly ManagedPluginInstallation[];
	readonly pendingActivations: readonly PendingPluginActivation[];
	readonly onOpenArchive: (installation?: ManagedPluginInstallation) => void;
}) {
	const t = useT();
	const pro = useEntitlement("pro");
	const drafts = props.workspaces.filter(({ isActivated }) => !isActivated);
	return (
		<div className="flex flex-col gap-6 pb-4">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
				<p className="text-body leading-6 text-text-muted">
					{t(kernelMessage("client.plugins.panel.intro"))}
				</p>
				<Button
					variant="primary"
					className="shrink-0 self-start"
					disabled={props.pending || !pro}
					onClick={() => props.onOpenArchive()}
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
				feedback={
					props.feedback?.installationId === undefined && props.feedback?.field === undefined
						? props.feedback
						: undefined
				}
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
			{drafts.length === 0 ? null : (
				<section className="flex flex-col gap-2">
					<h2 className="text-label font-semibold text-text-muted">
						{t(kernelMessage("client.plugins.drafts.title"))}
					</h2>
					<RowGroup>
						{drafts.map((workspace) => (
							<DraftI18n workspace={workspace} key={workspace.pluginId}>
								<DraftRow
									workspace={workspace}
									pending={props.pending}
									onAction={props.onAction}
									pendingActivations={props.pendingActivations}
								/>
							</DraftI18n>
						))}
					</RowGroup>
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
							pendingActivations={props.pendingActivations}
							workspace={props.workspaces.find(
								({ pluginId }) => pluginId === installation.pluginId,
							)}
							feedback={
								props.feedback?.installationId === installation.installationId
									? props.feedback
									: undefined
							}
						/>
					))}
				</RowGroup>
			)}
			<PublisherSection
				pending={props.pending}
				onAction={props.onAction}
				publisher={props.publisher}
				key={props.publisher.publisher}
				error={props.feedback?.field === "publisher" ? props.feedback.message : undefined}
			/>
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
	const { review } = props.activation;
	return (
		<div className="flex flex-col gap-4 py-4 first:pt-0 last:pb-0">
			<ReviewI18n review={review}>
				<ReviewedPlugin metadata={review.metadata} installedVersion={review.activeVersion} />
				<PendingActivationDetails {...props} />
			</ReviewI18n>
		</div>
	);
}

/** Registers a never-activated draft's name catalogs under its plugin's namespace. */
function DraftI18n(props: { readonly children: ReactNode; readonly workspace: PluginDraft }) {
	const { locale, registry } = useI18nSnapshot();
	const { pluginId, nameCatalogs } = props.workspace;
	const draftRegistry = useMemo(
		() =>
			Object.entries(nameCatalogs ?? {}).reduce(
				(current, [catalogLocale, catalog]) =>
					registerCatalog(current, pluginId, catalogLocale, catalog),
				registry,
			),
		[nameCatalogs, pluginId, registry],
	);
	return (
		<I18nProvider locale={locale} registry={draftRegistry}>
			{props.children}
		</I18nProvider>
	);
}

function PendingActivationDetails(props: {
	readonly pending: boolean;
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
			<ActivationReview review={activation.review} installations={props.installations} />
			<div className="flex flex-wrap gap-2">
				<Button
					variant="primary"
					disabled={props.pending || !pro}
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
					onClick={() => props.onAction({ activation, kind: "decline" })}
					aria-label={t(kernelMessage("client.plugins.pending.decline-named", { name }))}
				>
					{t(kernelMessage("client.plugins.pending.decline"))}
				</Button>
			</div>
		</>
	);
}

function PublisherSection(props: {
	readonly pending: boolean;
	readonly error: Text | undefined;
	readonly publisher: PluginPublisher;
	readonly onAction: (action: PluginManagementAction) => void;
}) {
	const t = useT();
	const { publisher, canChange } = props.publisher;
	const [value, setValue] = useState(publisher ?? "");
	const [touched, setTouched] = useState(false);
	const invalid = !isPublisher(value);
	const title = t(kernelMessage("client.plugins.publisher.title"));
	if (!canChange) {
		return (
			<RowGroup>
				<Row
					title={title}
					description={t(kernelMessage("client.plugins.publisher.locked"))}
					trailing={
						<span className="shrink-0 text-body text-text-muted">
							{publisher ?? t(kernelMessage("client.plugins.publisher.unset"))}
						</span>
					}
				/>
			</RowGroup>
		);
	}
	return (
		<form
			className="flex flex-col gap-3 sm:flex-row sm:items-start"
			onSubmit={(event) => {
				event.preventDefault();
				setTouched(true);
				if (!invalid) {
					props.onAction({ publisher: value, kind: "publisher" });
				}
			}}
		>
			<Field
				label={title}
				className="flex-1"
				hint={t(kernelMessage("client.plugins.publisher.hint"))}
				error={
					touched && invalid ? t(kernelMessage("client.plugins.publisher.invalid")) : props.error
				}
			>
				{(control) => (
					<TextField
						{...control}
						value={value}
						spellCheck={false}
						autoCapitalize="none"
						onChange={(event) => setValue(event.target.value)}
					/>
				)}
			</Field>
			<Button
				type="submit"
				className="self-start sm:mt-6"
				disabled={props.pending || value === publisher}
			>
				{t(kernelMessage("client.plugins.publisher.save"))}
			</Button>
		</form>
	);
}

function InstallationCard(props: InstallationProps) {
	const t = useT();
	const installation = props.installation;
	const health =
		installation.health === "ready" ? undefined : healthPresentation[installation.health];
	const draft = draftState(props.workspace, props.pendingActivations);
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
					<Badge size="sm" variant="warning" className="hidden shrink-0 sm:inline-flex">
						{t(kernelMessage("client.plugins.paused"))}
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
				{draft === undefined ? null : (
					<Badge size="sm" className="shrink-0" variant={draft.variant}>
						{t(draft.label)}
					</Badge>
				)}
				<AppIcon
					name="chevron-down"
					className="shrink-0 text-text-muted transition-transform group-open:rotate-180"
				/>
			</summary>
			<InstallationDetails {...props} />
		</details>
	);
}

function DraftRow(props: {
	readonly pending: boolean;
	readonly workspace: PluginDraft;
	readonly onAction: (action: PluginManagementAction) => void;
	readonly pendingActivations: readonly PendingPluginActivation[];
}) {
	const t = useT();
	const { workspace } = props;
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	const discardTrigger = useRef<HTMLButtonElement>(null);
	const state = draftState(workspace, props.pendingActivations);
	const name = t(workspace.name ?? kernelMessage("client.plugins.drafts.untitled"));
	return (
		<div className="flex flex-col gap-3 px-4 py-3">
			<div className="flex items-center gap-3">
				<AppIcon size="lg" name={workspace.icon ?? "puzzle"} className="shrink-0 text-text-muted" />
				<span className="min-w-0 flex-1 truncate text-body font-medium text-text">{name}</span>
				{state === undefined || state === draftStates.inactive ? null : (
					<Badge size="sm" className="shrink-0" variant={state.variant}>
						{t(state.label)}
					</Badge>
				)}
			</div>
			<DraftActions
				name={name}
				workspace={workspace}
				pending={props.pending}
				onAction={props.onAction}
				installationId={undefined}
			>
				<Button
					type="button"
					ref={discardTrigger}
					variant="dangerGhost"
					disabled={props.pending}
					onClick={() => setConfirmDiscard(true)}
					aria-label={t(kernelMessage("client.plugins.drafts.discard-named", { name }))}
				>
					{t(kernelMessage("client.plugins.drafts.discard"))}
				</Button>
			</DraftActions>
			{confirmDiscard ? (
				<DestructiveConfirmation
					pending={props.pending}
					errorMessage={undefined}
					triggerRef={discardTrigger}
					onClose={() => setConfirmDiscard(false)}
					detail={t(kernelMessage("client.plugins.drafts.discard-detail"))}
					pendingLabel={t(kernelMessage("client.plugins.drafts.discarding"))}
					actionLabel={t(kernelMessage("client.plugins.drafts.discard-action"))}
					title={t(kernelMessage("client.plugins.drafts.discard-title", { name }))}
					onConfirm={() => {
						props.onAction({ workspace, kind: "discard" });
						setConfirmDiscard(false);
					}}
				/>
			) : null}
		</div>
	);
}

/** A draft's build diagnostics, with links to preview it, download it and read its source. */
function DraftActions(props: {
	readonly name: Text;
	readonly pending: boolean;
	readonly children?: ReactNode;
	readonly workspace: PluginDraft;
	readonly installationId: string | undefined;
	readonly onAction: (action: PluginManagementAction) => void;
}) {
	const t = useT();
	const [sourceOpen, setSourceOpen] = useState(false);
	const sourceTrigger = useRef<HTMLButtonElement>(null);
	const { workspace } = props;
	const { build } = workspace;
	const preview = draftPreview(workspace);
	return (
		<div className="flex flex-col gap-3">
			{workspace.build.status === "failed" ? (
				<PluginDiagnosticList diagnostics={workspace.build.diagnostics} />
			) : null}
			<div className="flex flex-wrap gap-2">
				{preview === undefined ? null : (
					<a
						href={preview}
						className={buttonClassName("secondary")}
						aria-label={t(
							kernelMessage("client.plugins.draft.preview-named", { name: props.name }),
						)}
					>
						{t(kernelMessage("client.plugins.draft.preview"))}
					</a>
				)}
				{build.status === "built" && !build.isActive ? (
					<Button
						type="button"
						variant="secondary"
						disabled={props.pending}
						aria-label={t(
							kernelMessage("client.plugins.draft.download-named", { name: props.name }),
						)}
						onClick={() =>
							props.onAction({
								kind: "export",
								installationId: props.installationId,
								revision: {
									pluginId: workspace.pluginId,
									packageId: workspace.packageId,
									contentHash: build.contentHash,
								},
							})
						}
					>
						{t(kernelMessage("client.plugins.draft.download"))}
					</Button>
				) : null}
				<Button
					type="button"
					variant="secondary"
					ref={sourceTrigger}
					onClick={() => setSourceOpen(true)}
					aria-label={t(
						kernelMessage("client.plugins.draft.view-source-named", { name: props.name }),
					)}
				>
					{t(kernelMessage("client.plugins.draft.view-source"))}
				</Button>
				{props.children}
			</div>
			{sourceOpen ? (
				<PluginSourceDialog
					name={props.name}
					triggerRef={sourceTrigger}
					pluginId={workspace.pluginId}
					onClose={() => setSourceOpen(false)}
				/>
			) : null}
		</div>
	);
}

function InstallationDetails(props: InstallationProps) {
	const t = useT();
	const installation = props.installation;
	const pro = useEntitlement("pro");
	const [confirmRemoval, setConfirmRemoval] = useState(false);
	const [reporting, setReporting] = useState(false);
	const uninstallTrigger = useRef<HTMLButtonElement>(null);
	const reportTrigger = useRef<HTMLButtonElement>(null);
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
			t(kernelMessage("client.plugins.panel.technical.execution")),
			t(
				installation.isHidden
					? kernelMessage("client.plugins.paused")
					: kernelMessage("client.plugins.panel.allowed"),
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
			{installation.health === "ready" && (
				<p className="text-label text-text-muted">
					{t(
						installation.isHidden
							? kernelMessage("client.plugins.panel.paused-detail")
							: kernelMessage("client.plugins.panel.pause-detail"),
					)}
				</p>
			)}
			<div className="flex flex-wrap items-center gap-2">
				{installation.isHidden || installation.health !== "ready" ? (
					<Button
						disabled={props.pending}
						onClick={() => props.onAction({ installation, kind: "state", isHidden: false })}
					>
						{t(
							installation.health === "ready"
								? kernelMessage("client.plugins.panel.resume")
								: kernelMessage("client.plugins.panel.re-enable"),
						)}
					</Button>
				) : null}
				{installation.isHidden ? null : (
					<Button
						variant="secondary"
						disabled={props.pending}
						onClick={() => props.onAction({ installation, kind: "state", isHidden: true })}
					>
						{t(kernelMessage("client.plugins.panel.pause"))}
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
					{props.workspace === undefined ? null : (
						<DetailsSection title={t(kernelMessage("client.plugins.draft.title"))}>
							<DraftActions
								pending={props.pending}
								onAction={props.onAction}
								name={t(installation.name)}
								workspace={props.workspace}
								installationId={installation.installationId}
							/>
						</DetailsSection>
					)}
					{Object.keys(installation.configSchema.fields).length === 0 ? null : (
						<DetailsSection title={t(kernelMessage("client.plugins.panel.configuration"))}>
							<PluginConfigForm
								pending={props.pending}
								stored={installation.config}
								schema={installation.configSchema}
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
								disabled={props.pending}
								onClick={() =>
									props.onAction({
										kind: "export",
										installationId: installation.installationId,
										revision: {
											pluginId: installation.pluginId,
											packageId: installation.packageId,
											contentHash: installation.contentHash,
										},
									})
								}
							>
								{t(kernelMessage("client.plugins.panel.export"))}
							</Button>
							<Button
								type="button"
								variant="dangerGhost"
								ref={uninstallTrigger}
								disabled={props.pending}
								onClick={() => setConfirmRemoval(true)}
							>
								{t(kernelMessage("client.plugins.panel.uninstall"))}
							</Button>
						</div>
					</DetailsSection>
				</>
			) : (
				<div className="flex flex-wrap items-center justify-between gap-2">
					<p className="min-w-0 flex-1 text-label text-text-muted">
						{t(kernelMessage("client.plugins.panel.system-note"))}
					</p>
					<Button
						size="sm"
						variant="secondary"
						ref={reportTrigger}
						onClick={() => setReporting(true)}
					>
						<AppIcon name="flag" />
						{t(kernelMessage("client.plugins.panel.report"))}
					</Button>
				</div>
			)}
			{reporting ? (
				<ReportContentDialog
					triggerRef={reportTrigger}
					onClose={() => setReporting(false)}
					onSubmitted={() => setReporting(false)}
					subject={{
						kind: "plugin",
						icon: installation.icon,
						name: t(installation.name),
						pluginId: installation.pluginId,
					}}
				/>
			) : null}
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
