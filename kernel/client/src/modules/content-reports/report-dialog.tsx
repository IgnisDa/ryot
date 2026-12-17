import type { ContentReportReason } from "@ryot-io/contract/modules/content-reports/schemas";
import type { EntityId, PluginId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	Row,
	RowGroup,
	Skeleton,
	StatusMessage,
	SwitchRow,
} from "@ryot-io/plugin-ui-sdk";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect } from "effect";
import { type ReactNode, type RefObject, useState } from "react";

import { contentReportReasons, reportReasonMessages } from "./reasons";
import {
	type ContentReportSubmission,
	reportTargetQuery,
	submitContentReportMutation,
} from "./service";

type ReportValues = {
	readonly hide: boolean;
	readonly report: boolean;
	readonly details: string;
	readonly reason: "" | ContentReportReason;
};

type ReportSubject =
	| { readonly kind: "entity"; readonly entityId: EntityId }
	| {
			readonly name: Text;
			readonly icon: string;
			readonly kind: "plugin";
			readonly pluginId: PluginId;
	  };

export function ReportContentDialog(props: {
	readonly onClose: () => void;
	readonly subject: ReportSubject;
	readonly onSubmitted: (hidden: boolean) => void;
	readonly triggerRef?: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const subject = props.subject;
	if (subject.kind === "plugin") {
		return (
			<ReportForm
				hideable={false}
				onClose={props.onClose}
				triggerRef={props.triggerRef}
				onSubmitted={props.onSubmitted}
				title={t(kernelMessage("client.content-reports.title.plugin"))}
				preview={<SubjectPreview icon={subject.icon} name={subject.name} />}
				submission={(values) => ({
					kind: "plugin",
					payload: { pluginId: subject.pluginId, ...reportFields(values) },
				})}
			/>
		);
	}
	return <EntityReport {...props} entityId={subject.entityId} />;
}

function EntityReport(props: {
	readonly entityId: EntityId;
	readonly onClose: () => void;
	readonly onSubmitted: (hidden: boolean) => void;
	readonly triggerRef?: undefined | RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const target = useRyotQuery(reportTargetQuery, { entityId: props.entityId });
	const title = t(kernelMessage("client.content-reports.title.entity"));
	const data = target.data;
	if (data === undefined || data === null || data.ownership !== "global") {
		return (
			<Dialog
				title={title}
				onClose={props.onClose}
				triggerRef={props.triggerRef}
				closeLabel={t(kernelMessage("common.action.close"))}
			>
				{target.isPending ? <Skeleton className="h-16" /> : null}
				{target.isError ? (
					<StatusMessage
						tone="error"
						action={{ onClick: target.refetch, label: t(kernelMessage("common.action.try-again")) }}
					>
						{t(kernelMessage("client.content-reports.load-failed"))}
					</StatusMessage>
				) : null}
				{data === null || (data !== undefined && data.ownership !== "global") ? (
					<p className="text-body text-text-muted">
						{t(kernelMessage("client.content-reports.unavailable"))}
					</p>
				) : null}
			</Dialog>
		);
	}
	const schema = data.schema.items.at(0);
	return (
		<ReportForm
			hideable
			title={title}
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			onSubmitted={props.onSubmitted}
			submission={(values) => ({
				kind: "entity",
				payload: {
					hide: values.hide,
					entityId: props.entityId,
					...(values.report ? { report: reportFields(values) } : {}),
				},
			})}
			preview={
				<SubjectPreview
					kind={schema === undefined ? undefined : t(schema.name)}
					name={data.restriction === null ? data.name : t(data.restriction)}
					icon={data.restriction === null ? (schema?.icon ?? "box") : "lock"}
				/>
			}
		/>
	);
}

const reportFields = (values: ReportValues) => ({
	reason: values.reason === "" ? ("other" as const) : values.reason,
	...(values.details.trim() === "" ? {} : { details: values.details.trim() }),
});

function SubjectPreview(props: {
	readonly icon: string;
	readonly name: string;
	readonly kind?: Text | undefined;
}) {
	return (
		<RowGroup>
			<Row
				title={props.name}
				description={props.kind}
				leading={<AppIcon size="md" name={props.icon} className="text-text-muted" />}
			/>
		</RowGroup>
	);
}

function ReportForm(props: {
	readonly title: Text;
	readonly hideable: boolean;
	readonly preview: ReactNode;
	readonly onClose: () => void;
	readonly onSubmitted: (hidden: boolean) => void;
	readonly triggerRef?: undefined | RefObject<null | HTMLButtonElement>;
	readonly submission: (values: ReportValues) => ContentReportSubmission;
}) {
	const t = useT();
	const submit = useRyotMutation(submitContentReportMutation);
	const [sent, setSent] = useState<null | { readonly hidden: boolean }>(null);
	const defaultValues: ReportValues = {
		reason: "",
		details: "",
		hide: props.hideable,
		report: !props.hideable,
	};
	const form = useAppForm({
		defaultValues,
		onSubmit: ({ value }) =>
			Effect.runPromise(
				submit.mutateEffect(props.submission(value)).pipe(
					Effect.match({
						onFailure: () => undefined,
						onSuccess: () => {
							if (value.report) {
								setSent({ hidden: value.hide });
							} else {
								props.onSubmitted(value.hide);
							}
						},
					}),
				),
			),
	});

	if (sent !== null) {
		const done = () => props.onSubmitted(sent.hidden);
		return (
			<Dialog
				onClose={done}
				closeLabel={t(kernelMessage("common.action.close"))}
				title={t(kernelMessage("client.content-reports.sent.title"))}
				description={t(kernelMessage("client.content-reports.sent.description"))}
				footer={<Button onClick={done}>{t(kernelMessage("common.action.done"))}</Button>}
			/>
		);
	}

	return (
		<form.AppForm>
			<Dialog
				title={props.title}
				onClose={props.onClose}
				triggerRef={props.triggerRef}
				dismissible={!submit.isPending}
				closeLabel={t(kernelMessage("common.action.close"))}
				footer={
					<>
						<Button variant="ghost" onClick={props.onClose} disabled={submit.isPending}>
							{t(kernelMessage("common.action.cancel"))}
						</Button>
						<form.Subscribe selector={(state) => state.values}>
							{(values) => (
								<form.SubmitButton disabled={!values.hide && !values.report}>
									{t(submitLabel(values))}
								</form.SubmitButton>
							)}
						</form.Subscribe>
					</>
				}
			>
				<Form form={form} label={props.title} className="grid gap-5">
					{props.preview}
					{props.hideable ? (
						<RowGroup>
							<form.Field name="hide">
								{(field) => (
									<SwitchRow
										checked={field.value}
										onChange={field.handleChange}
										title={t(kernelMessage("client.content-reports.hide"))}
										description={t(kernelMessage("client.content-reports.hide-hint"))}
									/>
								)}
							</form.Field>
							<form.Field name="report">
								{(field) => (
									<SwitchRow
										checked={field.value}
										onChange={field.handleChange}
										title={t(kernelMessage("client.content-reports.report"))}
									/>
								)}
							</form.Field>
						</RowGroup>
					) : null}
					<form.Subscribe selector={(state) => state.values.report}>
						{(report) =>
							report ? (
								<>
									<form.Field
										name="reason"
										validators={[
											{
												triggers: ["change", "blur"],
												run: ({ value }) =>
													value === ""
														? t(kernelMessage("client.content-reports.reason-required"))
														: undefined,
											},
										]}
									>
										{(field) => (
											<field.RadioList
												label={t(kernelMessage("client.content-reports.reason"))}
												options={contentReportReasons.map((reason) => ({
													value: reason,
													label: t(reportReasonMessages[reason]),
												}))}
											/>
										)}
									</form.Field>
									<form.Field name="details">
										{(field) => (
											<field.TextArea
												optional
												rows={3}
												maxLength={1000}
												label={t(kernelMessage("client.content-reports.details"))}
											/>
										)}
									</form.Field>
									<p className="text-label text-text-muted">
										{t(
											kernelMessage("client.content-reports.recipient", {
												subject: props.hideable ? "title" : "plugin",
											}),
										)}
									</p>
								</>
							) : null
						}
					</form.Subscribe>
					{submit.error !== null ? (
						<StatusMessage tone="error">
							{t(kernelMessage("client.content-reports.failed"))}
						</StatusMessage>
					) : null}
				</Form>
			</Dialog>
		</form.AppForm>
	);
}

const submitLabel = (values: ReportValues) => {
	if (values.hide && values.report) {
		return kernelMessage("client.content-reports.submit.both");
	}
	return values.hide
		? kernelMessage("client.content-reports.submit.hide")
		: kernelMessage("client.content-reports.submit.report");
};
