import { useFormatters, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { localDateOf, type TimeZone } from "@ryot-io/plugin-kit/schema";
import { Button, Dialog, RadioList, SegmentedControl, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { type RefObject, useState } from "react";

import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import { MAX_ACTIVITY_EPISODES } from "../../../shared/media-activity-operations";
import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import { useMediaMessages } from "../../messages";
import { type EpisodePager, PodcastEpisodes, ShowEpisodes } from "../episode-picker";
import { ActivityContextDialog } from "./context-dialog";
import { ActivityDetailFields } from "./details";
import { type ActivityDraft, asksWhetherRunEnds, initialActivityDraft, isEpisodic } from "./draft";
import { activityEntryDraft } from "./draft-entry";
import { type ActivityDraftErrors, activityLogErrors, hasActivityErrors } from "./draft-errors";
import { EpisodeStep, type EpisodeStepProps, NO_EARLIER, useEarlierEpisodes } from "./episode-step";
import {
	type ActivityEpisode,
	defaultSeasonNumber,
	episodeCode,
	episodeCodeMessage,
	episodeLogContext,
	selectedEpisode,
} from "./episodes";
import {
	activityCopyLabels,
	activityIntents,
	activityStatusNote,
	activityStatusOptions,
} from "./labels";
import { FlatProgress, PositionProgress } from "./progress-fields";
import type { ActivityLogSubmission } from "./queries";
import { WhenField } from "./when-field";

type ActivityLogValues = { readonly backfill: boolean; readonly edits: Partial<ActivityDraft> };

type ActivityLogFieldsProps = EpisodeStepProps & {
	readonly today: string;
	readonly timeZone: TimeZone;
	readonly errors: ActivityDraftErrors;
	readonly onChange: (patch: Partial<ActivityDraft>) => void;
};

type ActivityLogDialogProps = {
	readonly entityId: string;
	readonly timeZone: TimeZone;
	readonly onClose: () => void;
	readonly onReview?: () => void;
	readonly log: ActivityLogSubmission;
	readonly logger: MediaActivityProfile;
	readonly context: MediaActivityLogContext;
	readonly initialEpisode?: ActivityEpisode;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
};

export function MediaActivityLogSheet(props: {
	readonly entityId: string;
	readonly onClose: () => void;
	readonly onReview?: () => void;
	readonly log: ActivityLogSubmission;
	readonly logger: MediaActivityProfile;
	readonly initialEpisode?: ActivityEpisode;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const text = useMediaMessages();
	return (
		<ActivityContextDialog
			onClose={props.onClose}
			title={text("log.title")}
			entityId={props.entityId}
			triggerRef={props.triggerRef}
			closeLabel={text("log.close")}
			unavailable={text("log.load.not-loggable")}
		>
			{(loaded) => <ActivityLogDialog {...props} {...loaded} />}
		</ActivityContextDialog>
	);
}

function StatusPicker(props: {
	readonly draft: ActivityDraft;
	readonly logger: MediaActivityProfile;
	readonly context: MediaActivityLogContext;
	readonly onChange: (patch: Partial<ActivityDraft>) => void;
}) {
	const text = useMediaMessages();
	const note = activityStatusNote(text, props.logger, props.context);
	return (
		<div className="flex flex-col gap-2">
			<RadioList
				variant="card"
				value={props.draft.status}
				label={text("property.status")}
				onChange={(status) => props.onChange({ status })}
				options={activityStatusOptions(text, props.logger).map((option) => {
					const current = option.value === props.context.state;
					return {
						disabled: current,
						value: option.value,
						label: option.label,
						description: current ? text("log.status.current") : option.detail,
					};
				})}
			/>
			{note === undefined ? null : <p className="text-text-muted">{note}</p>}
		</div>
	);
}

function ActivityLogDialog(props: ActivityLogDialogProps) {
	const { logger, context, entityId, initialEpisode } = props;
	const [seasonNumber, setSeasonNumber] = useState(() =>
		logger.family === "show"
			? (initialEpisode?.seasonNumber ?? defaultSeasonNumber(context))
			: undefined,
	);
	const [episodeId, setEpisodeId] = useState(initialEpisode?.id);
	const render = (pager: undefined | EpisodePager) => (
		<ActivityLogForm
			{...props}
			pager={pager}
			episodeId={episodeId}
			onSelect={setEpisodeId}
			seasonNumber={seasonNumber}
			onSeason={(next) => {
				setSeasonNumber(next);
				setEpisodeId(undefined);
			}}
		/>
	);

	if (logger.family === "show" && seasonNumber !== undefined) {
		return (
			<ShowEpisodes entityId={entityId} seasonNumber={seasonNumber}>
				{render}
			</ShowEpisodes>
		);
	}
	if (logger.family === "podcast") {
		return <PodcastEpisodes entityId={entityId}>{render}</PodcastEpisodes>;
	}
	return render(undefined);
}

function RunEndField(props: {
	readonly timeZone: TimeZone;
	readonly draft: ActivityDraft;
	readonly context: MediaActivityLogContext;
	readonly onChange: (patch: Partial<ActivityDraft>) => void;
}) {
	const { draft } = props;
	const text = useMediaMessages();
	const formatters = useFormatters();
	if (!asksWhetherRunEnds(draft, props.context, props.timeZone)) {
		return null;
	}
	let answer: undefined | "earlier" | "finishes";
	if (draft.endsRun !== undefined) {
		answer = draft.endsRun ? "finishes" : "earlier";
	}
	return (
		<div className="flex flex-col gap-2">
			<p className="text-body text-text">
				{text("log.run-end.question", {
					date: formatDate(formatters, "date", props.context.latestActivityAt ?? ""),
				})}
			</p>
			<RadioList
				variant="card"
				value={answer}
				label={text("log.run-end.label")}
				onChange={(next) => props.onChange({ endsRun: next === "finishes" })}
				options={[
					{ value: "finishes", label: text("log.run-end.finishes") },
					{ value: "earlier", label: text("log.run-end.earlier") },
				]}
			/>
		</div>
	);
}

function ActivityLogFields(props: ActivityLogFieldsProps) {
	const { draft, today, errors, logger, context } = props;
	return (
		<>
			{draft.intent === "episode" || (draft.intent === "progress" && isEpisodic(logger)) ? (
				<EpisodeStep {...props} />
			) : null}
			{draft.intent === "progress" && logger.family === "positional" ? (
				<PositionProgress
					draft={draft}
					logger={logger}
					context={context}
					error={errors.position}
					onChange={props.onChange}
				/>
			) : null}
			{draft.intent === "progress" && logger.family !== "positional" ? (
				<FlatProgress
					draft={draft}
					logger={logger}
					context={context}
					error={errors.percent}
					onChange={props.onChange}
				/>
			) : null}
			{draft.intent === "status" ? (
				<StatusPicker draft={draft} logger={logger} context={context} onChange={props.onChange} />
			) : (
				<WhenField
					today={today}
					draft={draft}
					logger={logger}
					error={errors.when}
					timeZone={props.timeZone}
					onChange={props.onChange}
				/>
			)}
			<RunEndField
				draft={draft}
				context={context}
				timeZone={props.timeZone}
				onChange={props.onChange}
			/>
			<ActivityDetailFields
				draft={draft}
				logger={logger}
				context={context}
				timeError={errors.time}
				onChange={props.onChange}
			/>
		</>
	);
}

function ActivityLogForm(
	props: ActivityLogDialogProps & {
		readonly episodeId: string | undefined;
		readonly pager: undefined | EpisodePager;
		readonly seasonNumber: number | undefined;
		readonly onSelect: (episodeId: string) => void;
		readonly onSeason: (seasonNumber: number) => void;
	},
) {
	const { logger, entityId, timeZone, initialEpisode } = props;
	const { pager, episodeId, seasonNumber } = props;
	const schedule = useRyotSchedule();
	const { log } = props;
	const text = useMediaMessages();
	const [openedOn] = useState(() => localDateOf(schedule.now(), timeZone));
	const [defaultValues] = useState<ActivityLogValues>({ edits: {}, backfill: false });
	const locked = log.isSending;

	const selected =
		pager === undefined
			? undefined
			: selectedEpisode({
					selectedId: episodeId,
					choices: pager.choices,
					initial: initialEpisode,
					nextUp: props.context.nextUp,
					seasonNumber: seasonNumber ?? null,
				});
	const contextOf = (values: ActivityLogValues) =>
		isEpisodic(logger) && values.edits.intent === "progress"
			? episodeLogContext(props.context, selected)
			: props.context;
	const draftOf = (values: ActivityLogValues) => ({
		...initialActivityDraft(logger, contextOf(values), openedOn),
		...values.edits,
	});
	const special = logger.family === "show" && selected?.seasonNumber === 0;
	const earlier = useEarlierEpisodes(
		selected === undefined || special || !isEpisodic(logger)
			? null
			: { kind: logger.family, parentEntityId: entityId, episodeEntityId: selected.id },
	);
	const plan = (values: ActivityLogValues) => {
		const context = contextOf(values);
		const draft = draftOf(values);
		const today = localDateOf(schedule.now(), timeZone);
		const episodic = draft.intent === "episode";
		const earlierIds =
			episodic && values.backfill && earlier.status === "ready"
				? earlier.episodes.map((episode) => episode.id)
				: [];
		const episodeEntityIds = selected === undefined ? [] : [...earlierIds, selected.id];
		const errors = activityLogErrors({ text, draft, today, logger, context, timeZone });
		const waiting =
			(episodic || (isEpisodic(logger) && draft.intent === "progress")) &&
			(selected === undefined ||
				(episodic &&
					values.backfill &&
					(earlier.status === "loading" || earlier.status === "error")));
		const labels = activityCopyLabels({
			text,
			draft,
			logger,
			context,
			name: props.context.name,
			episodeCount: episodeEntityIds.length,
			episodeCode:
				selected === undefined
					? undefined
					: {
							text: episodeCode(text, logger, selected),
							message: episodeCodeMessage(logger, selected),
						},
		});
		return {
			today,
			errors,
			labels,
			episodeEntityIds,
			blocked: waiting || hasActivityErrors(errors),
		};
	};
	const form = useAppForm({
		defaultValues,
		onSubmit: ({ value }) => {
			const draft = draftOf(value);
			const context = contextOf(value);
			const { labels, blocked, episodeEntityIds } = plan(value);
			const send = Effect.callback<void>((resume) => {
				const settle = () => resume(Effect.void);
				const onReview = labels.offerReview ? props.onReview : undefined;
				const chunks = [episodeEntityIds.slice(0, MAX_ACTIVITY_EPISODES)];
				for (
					let start = MAX_ACTIVITY_EPISODES;
					start < episodeEntityIds.length;
					start += MAX_ACTIVITY_EPISODES
				) {
					chunks.push(episodeEntityIds.slice(start, start + MAX_ACTIVITY_EPISODES));
				}
				const submit = (index: number): void => {
					log.submit(
						{
							label: labels.success,
							entry: activityEntryDraft({
								draft,
								logger,
								context,
								entityId,
								timeZone,
								partial: chunks.length > 1,
								episodeEntityIds: chunks[index] ?? [],
								episodeId:
									isEpisodic(logger) && draft.intent === "progress" ? selected?.id : undefined,
							}),
						},
						{
							onRejected: settle,
							onAccepted:
								index + 1 < chunks.length
									? () => submit(index + 1)
									: () => {
											settle();
											(onReview ?? props.onClose)();
										},
						},
					);
				};
				submit(0);
			});
			return Effect.runPromise(blocked || log.isSending ? Effect.void : send);
		},
	});
	/** Another episode starts from its own saved amount. */
	const forgetAmount = () =>
		form.setFieldValue("edits", ({ amount: _amount, amountUnit: _amountUnit, ...rest }) => rest);
	const patch = (next: Partial<ActivityDraft>) =>
		form.setFieldValue("edits", (current) => ({ ...current, ...next }));
	return (
		<form.AppForm>
			<form.Subscribe selector={(state) => state.values}>
				{(values) => {
					const draft = draftOf(values);
					const { today, labels, errors, blocked } = plan(values);
					return (
						<Dialog
							onClose={props.onClose}
							title={text("log.title")}
							dismissible={!log.isSending}
							triggerRef={props.triggerRef}
							closeLabel={text("log.close")}
							footer={
								<>
									<Button variant="secondary" onClick={props.onClose} disabled={log.isSending}>
										{text("common.action.cancel")}
									</Button>
									<form.SubmitButton disabled={blocked}>{labels.submit}</form.SubmitButton>
								</>
							}
						>
							<Form form={form} label={text("log.title")} className="flex flex-col gap-4">
								{activityIntents(text, logger).length < 2 ? null : (
									<SegmentedControl
										fill
										value={draft.intent}
										label={text("log.intent-label")}
										options={activityIntents(text, logger)}
										onChange={(intent) => patch({ intent })}
									/>
								)}
								<fieldset disabled={locked} className="flex min-w-0 flex-col gap-4">
									<ActivityLogFields
										draft={draft}
										today={today}
										pager={pager}
										errors={errors}
										locked={locked}
										logger={logger}
										onChange={patch}
										timeZone={timeZone}
										selected={selected}
										backfill={values.backfill}
										context={contextOf(values)}
										seasonNumber={seasonNumber}
										earlier={draft.intent === "progress" ? NO_EARLIER : earlier}
										onBackfill={(backfill) => form.setFieldValue("backfill", backfill)}
										onSelect={(id) => {
											forgetAmount();
											props.onSelect(id);
										}}
										onSeason={(season) => {
											forgetAmount();
											props.onSeason(season);
										}}
									/>
								</fieldset>
								{log.error === null ? null : (
									<StatusMessage tone="error">{text("log.save-failed")}</StatusMessage>
								)}
							</Form>
						</Dialog>
					);
				}}
			</form.Subscribe>
		</form.AppForm>
	);
}
