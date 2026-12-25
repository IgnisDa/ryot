import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	createReport,
	entitlementActionLabel,
	Modal,
	ModalClose,
	renderReportPng,
	ReportExportError,
	ReportProvider,
	type ReportSnapshot,
	StatusMessage,
	useReportReady,
} from "@ryot-io/plugin-ui-sdk";
import { Effect, Schema } from "effect";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useEntitlement } from "../queries/account";
import { useRyot, useRyotSchedule } from "../queries/provider";

class AnalyticsImageExportError extends Schema.TaggedError<
	AnalyticsImageExportError,
	{ readonly brand: unique symbol }
>()("AnalyticsImageExportError", {}) {}

export function AnalyticsReport(props: {
	readonly title: Text;
	readonly subtitle: Text;
	readonly children: ReactNode;
	/** Where the Save image button goes; it is left out while there is no such place. */
	readonly actionSlot: null | HTMLElement;
}) {
	const report = useMemo(() => createReport(), []);
	return (
		<>
			<ReportExport
				report={report}
				title={props.title}
				subtitle={props.subtitle}
				actionSlot={props.actionSlot}
			/>
			<ReportProvider report={report}>{props.children}</ReportProvider>
		</>
	);
}

function ReportExport(props: {
	readonly title: Text;
	readonly subtitle: Text;
	readonly actionSlot: null | HTMLElement;
	readonly report: ReturnType<typeof createReport>;
}) {
	const t = useT();
	const client = useRyot();
	const schedule = useRyotSchedule();
	const ready = useReportReady(props.report);
	const pro = useEntitlement("pro");
	const [preview, setPreview] = useState<string>();
	useEffect(
		() => () => {
			if (preview !== undefined) {
				URL.revokeObjectURL(preview);
			}
		},
		[preview],
	);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string>();
	const captured = useRef<undefined | ReportSnapshot>(undefined);
	const image = useRef<Blob | undefined>(undefined);
	const capturedRevision = useRef<number | undefined>(undefined);
	const saving = useRef(false);
	const cancel = useRef<undefined | (() => void)>(undefined);
	useEffect(() => () => cancel.current?.(), []);
	const save = () => {
		if (saving.current || !pro.granted) {
			return;
		}
		saving.current = true;
		setPending(true);
		setError(undefined);
		cancel.current = schedule.run(
			Effect.gen(function* () {
				const revision = props.report.revision();
				if (capturedRevision.current !== revision) {
					captured.current = undefined;
					image.current = undefined;
				}
				capturedRevision.current = revision;
				const snapshot =
					captured.current ??
					(yield* Effect.try({
						catch: () => new AnalyticsImageExportError(),
						try: () => props.report.snapshot(props.title, props.subtitle),
					}));
				captured.current = snapshot;
				const source = image.current ?? (yield* renderReportPng(snapshot));
				image.current = source;
				const result = yield* client.device({
					source,
					action: "export-file",
					fileName: `ryot-${props.title.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}.png`,
				});
				if (result.status === "denied" || result.status === "unsupported") {
					setPreview(URL.createObjectURL(source));
				} else if (result.status !== "done") {
					return yield* new AnalyticsImageExportError();
				}
				return yield* Effect.void;
			}).pipe(
				Effect.match({
					onSuccess: () => {
						captured.current = undefined;
						image.current = undefined;
						saving.current = false;
						setPending(false);
					},
					onFailure: (cause) => {
						saving.current = false;
						setPending(false);
						setError(
							t(
								cause instanceof ReportExportError && cause.reason === "too-large"
									? kernelMessage("sdk.analytics-export.too-large")
									: kernelMessage("sdk.analytics-export.failed"),
							),
						);
					},
				}),
			),
			() => undefined,
		);
	};
	const label = pending
		? t(kernelMessage("sdk.analytics-export.saving"))
		: entitlementActionLabel(t, t(kernelMessage("sdk.analytics-export.save")), "pro", pro.granted);
	return (
		<>
			{error === undefined ? null : <StatusMessage tone="error">{error}</StatusMessage>}
			{props.actionSlot === null
				? null
				: createPortal(
						<Button
							size="sm"
							onClick={save}
							variant="secondary"
							disabled={!ready || pending || !pro.granted}
						>
							{error && !pending ? t(kernelMessage("common.action.try-again")) : label}
						</Button>,
						props.actionSlot,
					)}
			{preview === undefined ? null : (
				<Modal
					label={props.title}
					onClose={() => setPreview(undefined)}
					containerClassName="items-center justify-center p-3"
					className="flex max-h-full w-full max-w-2xl flex-col gap-3 rounded-xl border border-border bg-surface p-4"
				>
					<div className="flex items-center justify-between gap-3">
						<h2 className="text-heading font-semibold text-text">{props.title}</h2>
						<ModalClose label={t(kernelMessage("common.action.close"))} />
					</div>
					<p className="text-label text-text-muted">
						{t(kernelMessage("sdk.analytics-export.hint"))}
					</p>
					<div className="min-h-0 overflow-y-auto">
						<img src={preview} alt={props.title} className="w-full" />
					</div>
				</Modal>
			)}
		</>
	);
}
