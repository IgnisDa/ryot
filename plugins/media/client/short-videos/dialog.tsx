import {
	useBackgroundSubmission,
	useFormatters,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { uniqueIgnoringCase } from "@ryot-io/plugin-kit/schema";
import { Button, Dialog, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { formatCalendarDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import type { RefObject } from "react";

import type { ShortVideoDay } from "../../shared/short-video-recipes";
import { shortVideoApps } from "../../shared/short-videos";
import { useMediaMessages } from "../messages";
import { setShortVideosSubmission, shortVideoDaysQuery } from "./queries";

type Draft = {
	readonly date: string;
	readonly app: readonly string[];
	readonly count: number | undefined;
};

/** Sets how many short videos were watched in an app on a day; with `day`, changes that count. */
export function ShortVideosDialog(props: {
	readonly today: string;
	readonly onClose: () => void;
	readonly apps: readonly string[];
	readonly day?: undefined | ShortVideoDay;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const { day, onClose } = props;
	const text = useMediaMessages();
	const formatters = useFormatters();
	const save = useBackgroundSubmission(setShortVideosSubmission);
	const title =
		day === undefined
			? text("short-videos.log")
			: text("short-videos.edit", {
					app: day.app,
					date: formatCalendarDate(formatters, "date", day.date),
				});
	const defaultValues: Draft = {
		count: day?.count,
		date: day?.date ?? props.today,
		app: day === undefined ? [] : [day.app],
	};
	const form = useAppForm({
		defaultValues,
		onSubmit: ({ value: { app, date, count } }) => {
			if (!save.isSending && app[0] !== undefined && count !== undefined) {
				save.submit({ day: { date, count, app: app[0].trim() } }, { onAccepted: onClose });
			}
		},
	});
	return (
		<form.AppForm>
			<Dialog
				title={title}
				onClose={onClose}
				dismissible={!save.isSending}
				triggerRef={props.triggerRef}
				closeLabel={text("common.action.close")}
				footer={
					<>
						<Button onClick={onClose} variant="secondary" disabled={save.isSending}>
							{text("common.action.cancel")}
						</Button>
						<form.SubmitButton disabled={save.isSending}>
							{save.isSending ? text("common.status.saving") : text("common.action.save")}
						</form.SubmitButton>
					</>
				}
			>
				<Form form={form} label={title} className="flex flex-col gap-4">
					{day === undefined ? (
						<>
							<form.Field
								name="app"
								validators={[
									{
										triggers: ["change"],
										run: ({ value }) =>
											value.length === 0 ? text("short-videos.app-required") : undefined,
									},
								]}
							>
								{(field) => (
									<field.TagInput
										maxItems={1}
										label={text("property.app")}
										placeholder={text("short-videos.app-placeholder")}
										suggestions={uniqueIgnoringCase([
											...props.apps,
											...Object.values(shortVideoApps),
										])}
									/>
								)}
							</form.Field>
							<form.Field
								name="date"
								validators={[
									{
										triggers: ["change"],
										run: ({ value }) =>
											value === "" ? text("short-videos.date-required") : undefined,
									},
								]}
							>
								{(field) => (
									<field.TextField type="date" max={props.today} label={text("property.date")} />
								)}
							</form.Field>
						</>
					) : null}
					<form.Field
						name="count"
						validators={[
							{
								triggers: ["change"],
								run: ({ value }) =>
									value === undefined || value < 1
										? text("short-videos.count-required")
										: undefined,
							},
						]}
					>
						{(field) => (
							<field.NumberField
								min={1}
								step={1}
								label={text("short-videos.count-label")}
								hint={
									day === undefined ? (
										<form.Subscribe
											selector={({ values }) => [values.app[0], values.date] as const}
										>
											{([app, date]) =>
												app === undefined || date === "" ? null : (
													<ReplacedCount app={app} date={date} />
												)
											}
										</form.Subscribe>
									) : undefined
								}
							/>
						)}
					</form.Field>
					{save.error === null ? null : (
						<StatusMessage tone="error">{text("log.save-failed")}</StatusMessage>
					)}
				</Form>
			</Dialog>
		</form.AppForm>
	);
}

function ReplacedCount(props: { readonly app: string; readonly date: string }) {
	const text = useMediaMessages();
	const days = useRyotQuery(shortVideoDaysQuery, { dates: [props.date] });
	const count = days.data?.items.find(({ app }) => app === props.app)?.count;
	return count === undefined ? null : text("short-videos.replaces", { count });
}
