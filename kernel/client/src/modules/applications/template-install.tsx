import type {
	AppDirectory,
	AppProfile,
	AppSettings,
} from "@ryot-io/contract/modules/applications/profiles";
import type {
	TemplatePlan,
	TemplateReview,
	TrackerTemplate,
} from "@ryot-io/contract/modules/applications/templates";
import type { Message } from "@ryot-io/i18n/message";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createRyotHostMutation, useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	FileButton,
	Notice,
	RadioList,
	RowGroup,
	StatusMessage,
	SwitchRow,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect } from "effect";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";

import { ApplicationsApi } from "#/api/applications";
import type { AuthenticatedApiError } from "#/api/authenticated";
import { KernelHostServices } from "#/host-services";
import { useEdge } from "#/modules/shell/authenticated-shell-context";
import { TrackerFormPreview } from "#/modules/trackers/review";
import { type TrackerEditFailure, trackerEditFailure } from "#/modules/trackers/service";

import { AppSettingsFields } from "./manager-editor";
import { readTemplateFile, type TemplateFileFailure } from "./template-install-file";

export const previewTemplateMutation = createRyotHostMutation<
	TemplatePlan,
	TemplateReview,
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.previewTemplate(hostServices.scope, { payload: input }),
	{ hostServices: KernelHostServices },
);

export const applyTemplateMutation = createRyotHostMutation<
	{ readonly plan: TemplatePlan; readonly fingerprint: string },
	{ readonly id: string },
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input, client, hostServices }) =>
		hostServices.runtime
			.runSync(ApplicationsApi)
			.applyTemplate(hostServices.scope, { payload: input })
			.pipe(Effect.ensuring(client.mutationCompleted.refresh)),
	{ hostServices: KernelHostServices },
);

const NEW_APP = ":new";

const fileFailures = {
	invalid: kernelMessage("client.template-install.file.invalid"),
	"too-large": kernelMessage("client.template-install.file.too-large"),
} as const;

type Failure = { readonly phase: "apply" | "review"; readonly failure: TrackerEditFailure };

type Step =
	| { readonly kind: "setup" }
	| { readonly kind: "review"; readonly plan: TemplatePlan; readonly review: TemplateReview };

export function TemplateInstall(props: {
	readonly disabled: boolean;
	readonly directory: AppDirectory;
	readonly onInstalled: (appId: string) => void;
}) {
	const t = useT();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [reading, setReading] = useState(false);
	const [template, setTemplate] = useState<null | TrackerTemplate>(null);
	const [fileFailure, setFileFailure] = useState<null | TemplateFileFailure>(null);
	const pick = (file: File) => {
		setReading(true);
		setFileFailure(null);
		void Effect.runPromise(
			readTemplateFile(file).pipe(
				Effect.match({
					onSuccess: (next) => {
						setReading(false);
						setTemplate(next);
					},
					onFailure: (failure) => {
						setReading(false);
						setFileFailure(failure);
					},
				}),
			),
		);
	};
	return (
		<div className="grid justify-items-start gap-2">
			<FileButton
				onPick={pick}
				ref={triggerRef}
				loading={reading}
				variant="secondary"
				disabled={props.disabled}
				accept=".json,application/json"
			>
				<AppIcon name="upload" />
				{t(kernelMessage("client.template-install.action"))}
			</FileButton>
			{fileFailure === null ? null : (
				<StatusMessage tone="error">{t(fileFailures[fileFailure])}</StatusMessage>
			)}
			{template === null ? null : (
				<TemplateDialog
					template={template}
					triggerRef={triggerRef}
					apps={props.directory.apps}
					onClose={() => setTemplate(null)}
					onInstalled={(appId) => {
						setTemplate(null);
						props.onInstalled(appId);
					}}
				/>
			)}
		</div>
	);
}

function TemplateExample(props: { readonly example: string }) {
	const t = useT();
	const headingId = useId();
	return (
		<section className="grid gap-1" aria-labelledby={headingId}>
			<h3 id={headingId} className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.template-install.example"))}
			</h3>
			<p className="text-body whitespace-pre-line text-text wrap-break-word">{props.example}</p>
			<p className="text-label text-text-muted">
				{t(kernelMessage("client.template-install.example-detail"))}
			</p>
		</section>
	);
}

function FailureNotice(props: {
	readonly failure: Failure;
	readonly disabled: boolean;
	readonly onRetry: () => void;
	readonly onReviewAgain: () => void;
}) {
	const t = useT();
	const { phase, failure } = props.failure;
	let message: Message =
		phase === "apply"
			? kernelMessage("client.template-install.failure.apply")
			: kernelMessage("client.template-install.failure.review");
	let action: ReactNode = (
		<Button size="sm" variant="secondary" onClick={props.onRetry} disabled={props.disabled}>
			{t(kernelMessage("common.action.try-again"))}
		</Button>
	);
	if (failure.kind === "changed" || failure.kind === "expired") {
		message = kernelMessage("client.template-install.failure.changed");
		action = (
			<Button size="sm" variant="secondary" disabled={props.disabled} onClick={props.onReviewAgain}>
				{t(kernelMessage("client.template-install.failure.review-again"))}
			</Button>
		);
	} else if (failure.kind === "unavailable") {
		message = kernelMessage("client.template-install.failure.unavailable");
		action = null;
	} else if (failure.kind === "rejected") {
		message = failure.reason;
		action = null;
	}
	return (
		<Notice tone="danger" icon={<AppIcon name="circle-alert" />}>
			<p>{t(message)}</p>
			{action === null ? null : <div className="mt-2 flex flex-wrap gap-2">{action}</div>}
		</Notice>
	);
}

function TemplateNotices(props: {
	readonly disabled: boolean;
	readonly declined: boolean;
	readonly onDecline: () => void;
	readonly review: TemplateReview;
	readonly updating: null | string;
}) {
	const t = useT();
	return (
		<div className="grid gap-3">
			{props.review.newReport ? (
				<Notice
					tone="info"
					icon={<AppIcon name="chart-column" />}
					title={t(kernelMessage("client.template-install.report"))}
					action={
						<Button
							size="sm"
							variant="secondary"
							disabled={props.disabled}
							onClick={props.onDecline}
						>
							{t(kernelMessage("client.template-install.report.decline"))}
						</Button>
					}
				>
					{t(kernelMessage("client.template-install.report.detail"))}
				</Notice>
			) : null}
			{props.declined ? (
				<Notice tone="info" icon={<AppIcon name="chart-column" />}>
					{t(kernelMessage("client.template-install.report.declined"))}
				</Notice>
			) : null}
			{props.review.endsAccess ? (
				<Notice tone="warning" icon={<AppIcon name="key-round" />}>
					{t(kernelMessage("client.template-install.ends-access"))}
				</Notice>
			) : null}
			<ul className="grid gap-1.5 text-label text-text-muted">
				<li>{t(kernelMessage("client.template-install.design-only"))}</li>
				{props.updating === null ? null : (
					<li>{t(kernelMessage("client.template-install.undo", { name: props.updating }))}</li>
				)}
			</ul>
		</div>
	);
}

function TemplateChanges(props: { readonly review: TemplateReview }) {
	const t = useT();
	const headingId = useId();
	const formatters = useFormatters();
	const { review } = props;
	const names = (list: readonly string[]) => formatters.list().format(list);
	const rows: readonly (readonly [string, readonly string[], (names: string) => Message])[] = [
		[
			"plus",
			review.added,
			(list) => kernelMessage("client.template-install.added", { names: list }),
		],
		[
			"pencil",
			review.changed,
			(list) => kernelMessage("client.template-install.changed", { names: list }),
		],
		[
			"archive",
			review.archived,
			(list) => kernelMessage("client.template-install.archived", { names: list }),
		],
		[
			"user",
			review.local,
			(list) => kernelMessage("client.template-install.local", { names: list }),
		],
	];
	const visible = rows.filter(([, list]) => list.length > 0);
	if (visible.length === 0 && review.conflicts.length === 0) {
		return null;
	}
	return (
		<section className="grid gap-2" aria-labelledby={headingId}>
			<h3 id={headingId} className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.template-install.changes"))}
			</h3>
			{visible.length === 0 ? null : (
				<RowGroup>
					<ul className="divide-y divide-border">
						{visible.map(([icon, list, message]) => (
							<li key={icon} className="flex min-h-12 items-center gap-3 px-4 py-2.5">
								<AppIcon name={icon} className="shrink-0 text-text-muted" />
								<span className="min-w-0 flex-1 text-body text-text wrap-break-word">
									{t(message(names(list)))}
								</span>
							</li>
						))}
					</ul>
				</RowGroup>
			)}
			{review.conflicts.length === 0 ? null : (
				<Notice tone="warning" icon={<AppIcon name="circle-alert" />}>
					{t(
						kernelMessage("client.template-install.conflicts", { names: names(review.conflicts) }),
					)}
				</Notice>
			)}
		</section>
	);
}

function TemplateDialog(props: {
	readonly onClose: () => void;
	readonly template: TrackerTemplate;
	readonly apps: readonly AppProfile[];
	readonly onInstalled: (appId: string) => void;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const edge = useEdge();
	const { template } = props;
	const preview = useRyotMutation(previewTemplateMutation);
	const applying = useRyotMutation(applyTemplateMutation);
	const matches = props.apps.filter((app) => app.templateSource === template.source);
	const [target, setTarget] = useState(NEW_APP);
	const [pin, setPin] = useState(false);
	const [report, setReport] = useState(template.permissions.report);
	const [settings, setSettings] = useState<AppSettings>({
		rule: null,
		start: "home",
		readOnly: false,
		theme: "inherit",
		name: template.design.name,
	});
	const [step, setStep] = useState<Step>({ kind: "setup" });
	const [failure, setFailure] = useState<null | Failure>(null);
	const reviewHeading = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		if (step.kind === "review") {
			reviewHeading.current?.focus();
		}
	}, [step.kind]);
	const existing = matches.find((app) => app.id === target);
	const name = settings.name.trim();
	const pending = preview.isPending || applying.isPending;

	const planWith = (reportAllowed: boolean): TemplatePlan => ({
		appId: existing?.id ?? null,
		name: existing?.name ?? name,
		start: existing?.start ?? settings.start,
		theme: existing?.theme ?? settings.theme,
		pin: existing === undefined ? pin : false,
		template: { ...template, example: null, permissions: { report: reportAllowed } },
	});

	const requestReview = (plan: TemplatePlan) => {
		setFailure(null);
		void Effect.runPromise(
			preview
				.mutateEffect(plan)
				.pipe(
					Effect.match({
						onSuccess: (review) => setStep({ plan, review, kind: "review" }),
						onFailure: (error) =>
							setFailure({ phase: "review", failure: trackerEditFailure(error) }),
					}),
				),
		);
	};

	const apply = (plan: TemplatePlan, review: TemplateReview) => {
		setFailure(null);
		void Effect.runPromise(
			applying
				.mutateEffect({ plan, fingerprint: review.fingerprint })
				.pipe(
					Effect.match({
						onSuccess: (result) => props.onInstalled(result.id),
						onFailure: (error) =>
							setFailure({ phase: "apply", failure: trackerEditFailure(error) }),
					}),
				),
		);
	};

	const declineReport = () => {
		setReport(false);
		requestReview(planWith(false));
	};

	const failureNotice =
		failure === null ? null : (
			<FailureNotice
				failure={failure}
				disabled={pending}
				onReviewAgain={() => requestReview(step.kind === "review" ? step.plan : planWith(report))}
				onRetry={() => {
					if (failure.phase === "apply" && step.kind === "review") {
						apply(step.plan, step.review);
					} else {
						requestReview(step.kind === "review" ? step.plan : planWith(report));
					}
				}}
			/>
		);

	const footer =
		step.kind === "setup" ? (
			<>
				<Button disabled={pending} variant="secondary" onClick={props.onClose}>
					{t(kernelMessage("common.action.cancel"))}
				</Button>
				<Button
					loading={preview.isPending}
					onClick={() => requestReview(planWith(report))}
					disabled={name === "" && existing === undefined}
				>
					{t(kernelMessage("client.template-install.review"))}
				</Button>
			</>
		) : (
			<>
				<Button
					disabled={pending}
					variant="secondary"
					onClick={() => {
						setFailure(null);
						setStep({ kind: "setup" });
					}}
				>
					{t(kernelMessage("common.action.back"))}
				</Button>
				<Button
					disabled={preview.isPending}
					loading={applying.isPending}
					onClick={() => apply(step.plan, step.review)}
				>
					{t(
						step.plan.appId === null
							? kernelMessage("client.template-install.apply.new")
							: kernelMessage("client.template-install.apply.update"),
					)}
				</Button>
			</>
		);

	return (
		<Dialog
			size="lg"
			footer={footer}
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			description={template.design.name}
			placement={edge.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={t(kernelMessage("client.template-install.title"))}
		>
			{step.kind === "setup" ? (
				<form
					className="grid gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						if (!pending && (name !== "" || existing !== undefined)) {
							requestReview(planWith(report));
						}
					}}
				>
					{matches.length === 0 ? null : (
						<div className="grid gap-2">
							<span className="text-label font-medium text-text">
								{t(kernelMessage("client.template-install.target"))}
							</span>
							<RadioList
								value={target}
								onChange={setTarget}
								label={t(kernelMessage("client.template-install.target"))}
								options={[
									{ value: NEW_APP, label: t(kernelMessage("client.template-install.target.new")) },
									...matches.map((app) => ({
										value: app.id,
										label: t(
											kernelMessage("client.template-install.target.update", { name: app.name }),
										),
									})),
								]}
							/>
						</div>
					)}
					{existing === undefined ? (
						<>
							<AppSettingsFields
								disabled={false}
								settings={settings}
								onChange={(patch) => setSettings({ ...settings, ...patch })}
							/>
							<RowGroup>
								<SwitchRow
									checked={pin}
									onChange={setPin}
									title={t(kernelMessage("client.template-install.pin"))}
								/>
							</RowGroup>
						</>
					) : (
						<p className="text-label text-text-muted">
							{t(kernelMessage("client.template-install.target.update-detail"))}
						</p>
					)}
					{failureNotice}
				</form>
			) : (
				<div className="grid gap-6">
					<h2
						tabIndex={-1}
						ref={reviewHeading}
						className="text-heading font-semibold text-text outline-none"
					>
						{t(kernelMessage("client.template-install.review-title"))}
					</h2>
					<TrackerFormPreview names design={step.review.design} />
					<TemplateChanges review={step.review} />
					{template.example === null ? null : <TemplateExample example={template.example} />}
					<TemplateNotices
						disabled={pending}
						review={step.review}
						onDecline={declineReport}
						updating={existing === undefined ? null : existing.name}
						declined={template.permissions.report && !step.plan.template.permissions.report}
					/>
					{failureNotice}
				</div>
			)}
		</Dialog>
	);
}
