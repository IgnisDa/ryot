import { REVIEW_NAMESPACE } from "@ryot-io/contract/modules/plugins/activation-review";
import { stampPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import type { PluginInspection } from "@ryot-io/contract/modules/plugins/schemas";
import { type Message, stampNamespace } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import { Button, Checkbox, FieldMessage, Notice } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import {
	pickBrowserUploadFile,
	SchemaFileField,
	type SchemaFileUpload,
} from "@ryot-io/plugin-ui-sdk/schema-form";
import { Effect, Match } from "effect";
import { useState } from "react";

import { ActivationReview, ReviewI18n } from "#/modules/plugins/management/activation-review";
import { PluginConfigForm } from "#/modules/plugins/management/config-form";
import { PluginDiagnosticList } from "#/modules/plugins/management/diagnostic-list";
import {
	errorDetail,
	errorDiagnostics,
	type ManagedPluginInstallation,
	pluginArchiveInspectionMutation,
	type PluginArchiveSubmission,
	type PluginManagementError,
} from "#/modules/plugins/management/service";
import { useSchemaFileUpload } from "#/modules/ui/schema-form-upload";
import { TechnicalDetails } from "#/modules/ui/technical-details";
import { WizardShell } from "#/modules/ui/wizard/wizard-shell";
import { wizardStepLabel } from "#/modules/ui/wizard/wizard-state";

const approval = ({ review }: PluginInspection) => ({
	impact: review.impact,
	changes: review.changes,
});

const STEPS = ["choose", "review", "configure"] as const;

const UNCONFIGURABLE_STEPS = ["choose", "review"] as const;

type Step = (typeof STEPS)[number];

const OUTBOUND_CHANGES = new Set(["site", "oauth-access", "entered-server", "oauth-provider"]);

const risks = (review: PluginInspection["review"]): readonly Message[] => [
	kernelMessage("client.plugins.archive.risk.code"),
	kernelMessage("client.plugins.archive.risk.change"),
	...(review.changes.some(({ kind }) => OUTBOUND_CHANGES.has(kind))
		? [kernelMessage("client.plugins.archive.risk.network")]
		: []),
	kernelMessage("client.plugins.archive.risk.unverified"),
];

export function PluginArchiveWizard(props: {
	readonly pending: boolean;
	readonly onClose: () => void;
	readonly installations: readonly ManagedPluginInstallation[];
	readonly installation?: undefined | ManagedPluginInstallation;
	readonly onSubmit: (
		submission: PluginArchiveSubmission,
	) => Effect.Effect<unknown, PluginManagementError>;
}) {
	const t = useT();
	const isUpdate = props.installation !== undefined;
	const upload = useSchemaFileUpload();
	const inspect = useRyotMutation(pluginArchiveInspectionMutation);
	const [step, setStep] = useState<Step>("choose");
	const [uploadToken, setUploadToken] = useState<string>();
	const [inspection, setInspection] = useState<PluginInspection>();
	const [acknowledged, setAcknowledged] = useState(false);
	const [failure, setFailure] = useState<PluginManagementError>();
	const [chosenFile, setChosenFile] = useState<Parameters<SchemaFileUpload>[0]>();
	const [reinspecting, setReinspecting] = useState(false);
	const busy = props.pending || reinspecting;
	const configurable =
		inspection === undefined || Object.keys(inspection.configSchema.fields).length > 0;
	const submitLabel = t(
		isUpdate
			? kernelMessage("client.plugins.archive.update")
			: kernelMessage("client.plugins.archive.install"),
	);
	let pendingMessage = isUpdate
		? kernelMessage("client.plugins.archive.updating")
		: kernelMessage("client.plugins.archive.installing");
	if (reinspecting) {
		pendingMessage = kernelMessage("client.plugins.archive.checking");
	}
	const pendingLabel = t(pendingMessage);
	let reviewActionLabel = submitLabel;
	if (configurable) {
		reviewActionLabel = t(kernelMessage("common.action.continue"));
	} else if (busy) {
		reviewActionLabel = pendingLabel;
	}
	const failureMessage = (shown: boolean) =>
		failure === undefined || !shown ? null : (
			<div className="flex flex-col gap-2">
				<FieldMessage>{errorDetail(t, failure)}</FieldMessage>
				<PluginDiagnosticList diagnostics={errorDiagnostics(failure)} />
			</div>
		);

	const uploadFile: SchemaFileUpload = (request) => {
		setChosenFile(request);
		return upload(request);
	};

	const inspectArchive = (token: string) =>
		inspect.mutateEffect({ uploadToken: token, installation: props.installation }).pipe(
			Effect.tap((result) =>
				Effect.sync(() => {
					setInspection(result);
					setUploadToken(token);
					setAcknowledged(false);
					setStep("review");
				}),
			),
			Effect.tapError(() => Effect.sync(() => setStep("choose"))),
		);

	// Submitting spends the upload, so a review that went stale is inspected again from a new one.
	const inspectAgain = Effect.gen(function* () {
		setReinspecting(true);
		const uploaded =
			chosenFile === undefined ? undefined : yield* Effect.promise(() => upload(chosenFile));
		if (uploaded?.kind !== "uploaded") {
			setUploadToken(undefined);
			setStep("choose");
			return;
		}
		yield* inspectArchive(uploaded.token).pipe(
			Effect.tapError(() => Effect.sync(() => setUploadToken(undefined))),
		);
	}).pipe(Effect.ensuring(Effect.sync(() => setReinspecting(false))));

	const submit = (config: PluginArchiveSubmission["config"]) => {
		if (inspection === undefined || uploadToken === undefined) {
			return;
		}
		setFailure(undefined);
		void Effect.runPromise(
			props.onSubmit({ config, uploadToken, approved: approval(inspection) }).pipe(
				Effect.catch((error) =>
					Effect.sync(() => setFailure(error)).pipe(
						Effect.andThen(error.reviewStale ? inspectAgain : Effect.void),
					),
				),
				Effect.ignore,
			),
		);
	};

	const goTo = (next: Step) => {
		setFailure(undefined);
		setStep(next);
	};

	const stepBody = Match.value(step).pipe(
		Match.when("choose", () => (
			<div className="flex flex-col gap-4">
				<p className="text-body leading-6 text-text-muted">
					{t(
						props.installation === undefined
							? kernelMessage("client.plugins.archive.choose")
							: kernelMessage("client.plugins.archive.choose-new", {
									name: t(props.installation.name),
								}),
					)}
				</p>
				<SchemaFileField
					value={uploadToken}
					uploadFile={uploadFile}
					allowedFileExtensions={["zip"]}
					pickFile={pickBrowserUploadFile}
					readyLabel={t(kernelMessage("client.plugins.archive.ready"))}
					label={t(kernelMessage("client.plugins.archive.field-label"))}
					onChange={(token) => {
						inspect.reset();
						setAcknowledged(false);
						setUploadToken(token);
					}}
				/>
				{inspect.error === null ? null : (
					<div className="flex flex-col gap-2">
						<FieldMessage>{errorDetail(t, inspect.error)}</FieldMessage>
						<PluginDiagnosticList diagnostics={errorDiagnostics(inspect.error)} />
					</div>
				)}
				<div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-end">
					<Button
						type="button"
						variant="primary"
						disabled={uploadToken === undefined || inspect.isPending}
						onClick={() =>
							uploadToken !== undefined &&
							void Effect.runPromise(Effect.ignore(inspectArchive(uploadToken)))
						}
					>
						{t(
							inspect.isPending
								? kernelMessage("client.plugins.archive.checking")
								: kernelMessage("common.action.continue"),
						)}
					</Button>
				</div>
			</div>
		)),
		Match.when("review", () =>
			inspection === undefined || uploadToken === undefined ? null : (
				<div className="flex flex-col gap-5">
					<ReviewI18n review={inspection.review}>
						<InspectionDetails inspection={inspection} installation={props.installation} />
						<ActivationReview review={inspection.review} installations={props.installations} />
					</ReviewI18n>
					<Notice
						tone="warning"
						icon={<AppIcon name="circle-alert" />}
						title={t(kernelMessage("client.plugins.archive.trust-title"))}
					>
						<ul className="mt-1.5 flex list-disc flex-col gap-1 pl-4 text-body text-text-muted">
							{risks(inspection.review).map((risk) => (
								<li key={risk.key}>{t(risk)}</li>
							))}
						</ul>
					</Notice>
					<Checkbox
						checked={acknowledged}
						onChange={setAcknowledged}
						label={t(kernelMessage("client.plugins.archive.acknowledge"))}
					/>
					{failureMessage(!configurable || failure?.reviewStale === true)}
					<div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-end">
						<Button
							type="button"
							variant="primary"
							disabled={!acknowledged || busy}
							onClick={() => (configurable ? goTo("configure") : submit({}))}
						>
							{reviewActionLabel}
						</Button>
						<Button
							type="button"
							disabled={busy}
							variant="secondary"
							onClick={() => goTo("choose")}
						>
							{t(kernelMessage("common.action.back"))}
						</Button>
					</div>
				</div>
			),
		),
		Match.when("configure", () =>
			inspection === undefined || uploadToken === undefined ? null : (
				<div className="flex flex-col gap-4">
					<p className="text-body leading-6 text-text-muted">
						{t(
							isUpdate
								? kernelMessage("client.plugins.archive.configure-update")
								: kernelMessage("client.plugins.archive.configure-new"),
						)}
					</p>
					{failureMessage(failure?.reviewStale !== true)}
					<ReviewI18n review={inspection.review}>
						<PluginConfigForm
							pending={busy}
							onSubmit={submit}
							submitLabel={submitLabel}
							pendingLabel={pendingLabel}
							stored={props.installation?.config}
							seedKey={`${uploadToken}:${inspection.review.metadata.version}`}
							schema={stampPropertySchema(REVIEW_NAMESPACE, inspection.configSchema)}
							actions={
								<Button
									type="button"
									disabled={busy}
									variant="secondary"
									onClick={() => goTo("review")}
								>
									{t(kernelMessage("common.action.back"))}
								</Button>
							}
						/>
					</ReviewI18n>
				</div>
			),
		),
		Match.exhaustive,
	);

	return (
		<WizardShell
			onClose={props.onClose}
			closeLabel={t(kernelMessage("client.plugins.archive.close"))}
			title={t(
				props.installation === undefined
					? kernelMessage("client.plugins.archive.install")
					: kernelMessage("client.plugins.archive.update-title", {
							name: t(props.installation.name),
						}),
			)}
			stepLabel={wizardStepLabel(step, configurable ? STEPS : UNCONFIGURABLE_STEPS, {
				review: t(kernelMessage("client.plugins.archive.step.review")),
				choose: t(kernelMessage("client.plugins.archive.step.choose")),
				configure: t(kernelMessage("client.plugins.archive.step.configure")),
			})}
		>
			{stepBody}
		</WizardShell>
	);
}

function InspectionDetails(props: {
	readonly inspection: PluginInspection;
	readonly installation: undefined | ManagedPluginInstallation;
}) {
	const t = useT();
	const { metadata } = props.inspection.review;
	return (
		<div className="flex items-start gap-3">
			<AppIcon size="lg" name={metadata.icon} className="mt-0.5 shrink-0 text-text-muted" />
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
					<span className="truncate text-heading font-semibold text-text">
						{t(stampNamespace(REVIEW_NAMESPACE, metadata.name))}
					</span>
					<span className="text-label text-text-muted">
						{t(
							props.installation === undefined
								? kernelMessage("client.plugins.version", { version: metadata.version })
								: kernelMessage("client.plugins.version-change", {
										to: metadata.version,
										from: props.installation.version,
									}),
						)}
					</span>
				</p>
				<p className="text-body text-text-muted">
					{t(stampNamespace(REVIEW_NAMESPACE, metadata.description))}
				</p>
				<TechnicalDetails label={t(kernelMessage("client.plugins.panel.technical"))}>
					<dl className="grid gap-0.5">
						<dt>{t(kernelMessage("client.plugins.panel.technical.package-id"))}</dt>
						<dd className="text-text">{metadata.packageId}</dd>
					</dl>
				</TechnicalDetails>
			</div>
		</div>
	);
}
