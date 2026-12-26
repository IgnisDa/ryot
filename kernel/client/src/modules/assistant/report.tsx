import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	Field,
	Notice,
	RadioList,
	Row,
	RowGroup,
	TextArea,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect } from "effect";
import { useState } from "react";

import { reportMutation } from "./service";

const choices: readonly (keyof typeof reasons)[] = ["danger", "abuse", "sexual", "other"];
const reasons = {
	abuse: kernelMessage("client.assistant.report.abuse"),
	other: kernelMessage("client.assistant.report.other"),
	danger: kernelMessage("client.assistant.report.danger"),
	sexual: kernelMessage("client.assistant.report.sexual"),
};
export function ReportResponse({ text }: { readonly text: string }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const [sent, setSent] = useState(false);
	const title = t(kernelMessage("client.assistant.report.title"));
	return sent ? (
		<p role="status" className="mt-1 text-label text-text-muted">
			{t(kernelMessage("client.assistant.report.sent"))}
		</p>
	) : (
		<>
			<Button
				size="sm"
				type="button"
				variant="ghost"
				className="-ml-2.5 mt-1"
				onClick={() => setOpen(true)}
			>
				<AppIcon name="circle-alert" />
				{title}
			</Button>
			{open ? (
				<ReportForm
					text={text}
					title={title}
					sent={() => setSent(true)}
					close={() => setOpen(false)}
				/>
			) : null}
		</>
	);
}
function ReportForm(props: {
	readonly title: Text;
	readonly text: string;
	readonly sent: () => void;
	readonly close: () => void;
}) {
	const t = useT();
	const [reason, setReason] = useState<keyof typeof reasons>("other");
	const [explanation, setExplanation] = useState("");
	const [excerpt, setExcerpt] = useState("");
	const [preview, setPreview] = useState(false);
	const report = useRyotMutation(reportMutation);
	const sending = report.isPending;
	const [failed, setFailed] = useState(false);
	const body = {
		reason,
		...(explanation.trim() ? { explanation: explanation.trim() } : {}),
		...(excerpt.trim() ? { excerpt: excerpt.trim() } : {}),
	};
	const send = () => {
		void Effect.runPromise(
			report.mutateEffect(body).pipe(
				Effect.map((ok) => {
					if (ok) {
						props.sent();
					} else {
						setFailed(true);
					}
				}),
			),
		);
	};
	return (
		<Dialog
			onClose={props.close}
			closeLabel={t(kernelMessage("common.action.cancel"))}
			title={preview ? t(kernelMessage("client.assistant.report.preview")) : props.title}
			footer={
				<>
					{preview ? (
						<Button disabled={sending} variant="secondary" onClick={() => setPreview(false)}>
							{t(kernelMessage("common.action.back"))}
						</Button>
					) : null}
					<Button loading={sending} onClick={preview ? send : () => setPreview(true)}>
						{t(
							preview
								? kernelMessage("client.assistant.report.send")
								: kernelMessage("client.assistant.report.preview"),
						)}
					</Button>
				</>
			}
		>
			<div className="grid min-w-0 grid-cols-1 gap-4">
				{preview ? (
					<RowGroup className="whitespace-pre-wrap wrap-anywhere">
						<Row
							description={t(reasons[reason])}
							title={t(kernelMessage("client.assistant.report.reason"))}
						/>
						{body.explanation ? (
							<Row
								description={body.explanation}
								title={t(kernelMessage("client.assistant.report.explanation"))}
							/>
						) : null}
						{body.excerpt ? (
							<Row
								description={body.excerpt}
								title={t(kernelMessage("client.assistant.report.excerpt"))}
							/>
						) : null}
					</RowGroup>
				) : (
					<>
						<div className="grid gap-2">
							<p className="text-label font-medium">
								{t(kernelMessage("client.assistant.report.reason"))}
							</p>
							<RadioList
								value={reason}
								onChange={setReason}
								className="grid-cols-2"
								label={t(kernelMessage("client.assistant.report.reason"))}
								options={choices.map((value) => ({ value, label: t(reasons[value]) }))}
							/>
						</div>
						<Field optional label={t(kernelMessage("client.assistant.report.explanation"))}>
							{(control) => (
								<TextArea
									{...control}
									maxLength={1000}
									value={explanation}
									onChange={(event) => setExplanation(event.target.value)}
								/>
							)}
						</Field>
						<div className="grid gap-1">
							<Field optional label={t(kernelMessage("client.assistant.report.excerpt"))}>
								{(control) => (
									<TextArea
										{...control}
										value={excerpt}
										maxLength={2000}
										onChange={(event) => setExcerpt(event.target.value)}
									/>
								)}
							</Field>
							<Button
								variant="link"
								className="justify-self-start"
								onClick={() => setExcerpt(props.text.slice(0, 2000))}
							>
								{t(kernelMessage("client.assistant.report.include"))}
							</Button>
						</div>
					</>
				)}
				<p className="text-label leading-relaxed text-text-muted">
					{t(kernelMessage("client.assistant.report.detail"))}
				</p>
				{failed ? (
					<Notice tone="danger">{t(kernelMessage("client.assistant.report.failed"))}</Notice>
				) : null}
			</div>
		</Dialog>
	);
}
