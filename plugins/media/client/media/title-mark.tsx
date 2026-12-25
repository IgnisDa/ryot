import {
	createRyotMutation,
	useBackgroundSubmission,
	useFormatters,
	useRyotMutation,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import {
	ActionForm,
	Button,
	CheckButton,
	formatDuration,
	MenuButton,
	type MenuItem,
	SettleOnDone,
	StatusMessage,
	TextField,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ReactNode, useRef, useState } from "react";

import { catalogMessage } from "../../shared/messages.generated";
import { useMediaCopy, useMediaMessages } from "../messages";
import { type ActivityLogOverlay, MediaActivityLogOverlay } from "./activity-log/button";
import { logActivitySubmission } from "./activity-log/queries";
import { isSubmitting, type MediaActivityLogger } from "./activity-log/state";
import { TimeAmountField } from "./activity-log/time-amount-field";
import {
	type MarkableTitle,
	type TitleLead,
	titleLead,
	type TitleMark,
	titleMark,
	titleProgress,
	updateAmount,
	updateMark,
} from "./activity-log/title-mark";

type TitleProps = { readonly title: MarkableTitle; readonly logger: MediaActivityLogger };

const useTitleMark = () => {
	const saving = useBackgroundSubmission(logActivitySubmission);
	return {
		failed: saving.error !== null,
		pending: isSubmitting(saving.state),
		save: ({ entry, saved }: TitleMark) => saving.submit({ entry, label: saved }),
	};
};

/** The round check on a title: one press marks its next episode, or the whole title. */
export function TitleCheck(props: TitleProps & { readonly tone?: "glass" | "plain" }) {
	const { title } = props;
	const { text, local } = useMediaCopy();
	const { save, failed, pending } = useTitleMark();
	const mark = titleMark(props.logger, title);
	if (mark === null) {
		return null;
	}
	return (
		<SettleOnDone done={pending}>
			<CheckButton
				done={pending}
				disabled={pending}
				onClick={() => save(mark)}
				tone={props.tone ?? "plain"}
				progress={titleProgress(title)}
				aria-description={failed ? text("log.save-failed") : undefined}
				label={text("log.quick.named", { name: title.name, action: local(mark.action) })}
			/>
		</SettleOnDone>
	);
}

function SaveFailed() {
	const text = useMediaMessages();
	return <StatusMessage tone="error">{text("log.save-failed")}</StatusMessage>;
}

const addToCollection = createRyotMutation<{ readonly entityId: string }, void>(
	({ input, client }) => client.screens.addToCollection(input).pipe(Effect.asVoid),
);

/** Everything else a card offers without opening its title. */
export function TitleCardMenu(
	props: TitleProps & { readonly compact: boolean; readonly tone?: "ghost" | "glass" },
) {
	const { title, logger } = props;
	const text = useMediaMessages();
	const { save, pending } = useTitleMark();
	const collections = useRyotMutation(addToCollection);
	const triggerRef = useRef<null | HTMLButtonElement>(null);
	const [open, setOpen] = useState<ActivityLogOverlay>();
	const label = text("log.quick.card-menu", { name: title.name });
	return (
		<>
			<MenuButton
				label={label}
				triggerRef={triggerRef}
				tone={props.tone ?? "ghost"}
				disabled={collections.isPending}
				items={[
					{ key: "log", label: text("log.title"), onSelect: () => setOpen("log") },
					...(title.state === "untracked" && !pending
						? [
								{
									key: "backlog",
									onSelect: () => save(backlogMark(title.id)),
									label: text("log.submit.status", { status: "backlog" }),
								},
							]
						: []),
					{
						key: "collection",
						label: text("collections.add"),
						onSelect: () => collections.mutate({ entityId: title.id }),
					},
					{
						key: "review",
						onSelect: () => setOpen("review"),
						label: text("review.rate-or-review"),
					},
				]}
			/>
			{open === undefined ? null : (
				<MediaActivityLogOverlay
					open={open}
					logger={logger}
					onChange={setOpen}
					entityId={title.id}
					triggerRef={triggerRef}
					compact={props.compact}
				/>
			)}
		</>
	);
}

const backlogMark = (entityId: string): TitleMark => ({
	entry: { entityId, kind: "status", status: "backlog" },
	action: catalogMessage("log.submit.status", { status: "backlog" }),
	saved: catalogMessage("log.success.status", { status: "backlog" }),
});

type LeadProps = TitleProps & { readonly onLog: (opener: HTMLButtonElement) => void };

/** The bookmark that adds an untracked title to the backlog. */
export function TitleBacklogButton(props: { readonly title: MarkableTitle }) {
	const { local } = useMediaCopy();
	const { save, failed, pending } = useTitleMark();
	const mark = backlogMark(props.title.id);
	if (props.title.state !== "untracked") {
		return null;
	}
	return (
		<>
			<Button size="lg" disabled={pending} variant="secondary" onClick={() => save(mark)}>
				<AppIcon name="bookmark" />
				{local(mark.action)}
			</Button>
			{failed ? <SaveFailed /> : null}
		</>
	);
}

/** The backlog action of an untracked title, for a menu. */
export function useTitleBacklogItem(title: undefined | MarkableTitle) {
	const { local } = useMediaCopy();
	const { save, failed, pending } = useTitleMark();
	const mark = title?.state === "untracked" ? backlogMark(title.id) : undefined;
	const item: MenuItem | undefined =
		mark === undefined
			? undefined
			: {
					key: "backlog",
					disabled: pending,
					label: local(mark.action),
					onSelect: () => save(mark),
				};
	return { item, error: failed ? <SaveFailed /> : null };
}

/** The detailed log form, returning focus to whichever button opened it. */
export function useTitleLogForm(props: {
	readonly entityId: string;
	readonly compact: boolean;
	readonly logger: undefined | MediaActivityLogger;
}) {
	const openerRef = useRef<null | HTMLButtonElement>(null);
	const [open, setOpen] = useState<ActivityLogOverlay>();
	return {
		openLog: (opener: null | HTMLButtonElement) => {
			openerRef.current = opener;
			setOpen("log");
		},
		form:
			open === undefined || props.logger === undefined ? null : (
				<MediaActivityLogOverlay
					open={open}
					onChange={setOpen}
					logger={props.logger}
					triggerRef={openerRef}
					compact={props.compact}
					entityId={props.entityId}
				/>
			),
	};
}

/** The one or two large buttons a title leads with; what they do follows how the title is consumed. */
export function TitleLeadActions(
	props: LeadProps & {
		/** Shown beside the buttons, and out of the way while an amount is being entered. */
		readonly children?: ReactNode;
	},
) {
	const { title, logger } = props;
	const [updating, setUpdating] = useState(false);
	const { save, failed, pending } = useTitleMark();
	const lead = titleLead(logger, title);
	return (
		<>
			{updating && lead.kind === "update" ? (
				<UpdateForm
					onSave={save}
					title={title}
					logger={logger}
					finish={lead.finish}
					onClose={() => setUpdating(false)}
				/>
			) : (
				<>
					<LeadButtons
						lead={lead}
						title={title}
						onSave={save}
						logger={logger}
						pending={pending}
						onLog={props.onLog}
						onUpdate={() => setUpdating(true)}
					/>
					{props.children}
				</>
			)}
			{failed ? <SaveFailed /> : null}
		</>
	);
}

function MarkButton(props: {
	readonly mark: TitleMark;
	readonly pending: boolean;
	readonly prominent: boolean;
	readonly onSave: (mark: TitleMark) => void;
}) {
	const { local } = useMediaCopy();
	return (
		<Button
			size="lg"
			disabled={props.pending}
			onClick={() => props.onSave(props.mark)}
			variant={props.prominent ? "primary" : "secondary"}
		>
			{props.prominent ? <AppIcon name="check" /> : null}
			{local(props.mark.action)}
		</Button>
	);
}

function LeadButtons(
	props: LeadProps & {
		readonly lead: TitleLead;
		readonly pending: boolean;
		readonly onUpdate: () => void;
		readonly onSave: (mark: TitleMark) => void;
	},
) {
	const { lead, onSave, pending } = props;
	const text = useMediaMessages();
	if (lead.kind === "log") {
		return (
			<Button size="lg" onClick={(event) => props.onLog(event.currentTarget)}>
				<AppIcon name="plus" />
				{text("log.title")}
			</Button>
		);
	}
	if (lead.kind === "mark") {
		return <MarkButton prominent onSave={onSave} mark={lead.mark} pending={pending} />;
	}
	if (lead.kind === "start") {
		return (
			<>
				<MarkButton prominent onSave={onSave} mark={lead.start} pending={pending} />
				<MarkButton onSave={onSave} pending={pending} prominent={false} mark={lead.finish} />
			</>
		);
	}
	if (lead.kind === "update") {
		return (
			<>
				<Button size="lg" disabled={pending} onClick={props.onUpdate}>
					{text("log.quick.update", { unit: updateAmount(props.logger, props.title).unit })}
				</Button>
				<MarkButton onSave={onSave} pending={pending} prominent={false} mark={lead.finish} />
			</>
		);
	}
	return (
		<>
			<MarkButton prominent onSave={onSave} pending={pending} mark={lead.finish} />
			<Button size="lg" variant="secondary" onClick={(event) => props.onLog(event.currentTarget)}>
				{text("log.more-options")}
			</Button>
		</>
	);
}

function UpdateForm(
	props: TitleProps & {
		readonly finish: TitleMark;
		readonly onClose: () => void;
		readonly onSave: (mark: TitleMark) => void;
	},
) {
	const { title, logger } = props;
	const text = useMediaMessages();
	const formatters = useFormatters();
	const { unit, total, current } = updateAmount(logger, title);
	const [draft, setDraft] = useState(current === undefined ? "" : String(current));
	const amount = Number(draft.trim());
	const valid = draft.trim() !== "" && Number.isFinite(amount) && amount > 0;
	let length: string | undefined;
	if (unit === "percent") {
		length = text("common.percent-sign");
	} else if (total !== undefined) {
		length =
			unit === "minutes"
				? text("log.flat.hint-time", {
						kind: "of",
						time: formatDuration(formatters, total * 60, "minute"),
					})
				: text("log.quick.of-total", { unit, total });
	}
	const save = () => {
		if (valid) {
			props.onClose();
			props.onSave(updateMark(logger, title, amount, props.finish));
		}
	};
	return (
		<ActionForm
			onSubmit={save}
			label={text("log.quick.update", { unit })}
			className="flex flex-wrap items-center gap-2"
		>
			{unit === "minutes" ? (
				<TimeAmountField
					autoFocus
					hideLabel
					amount={draft}
					error={undefined}
					onChange={setDraft}
					label={text("log.quick.amount", { unit })}
				/>
			) : (
				<TextField
					autoFocus
					type="text"
					value={draft}
					className="w-24"
					inputMode="decimal"
					aria-label={text("log.quick.amount", { unit })}
					onFocus={(event) => event.currentTarget.select()}
					onChange={(event) => setDraft(event.currentTarget.value)}
				/>
			)}
			<span className="text-label text-text-muted">{length}</span>
			<Button size="lg" onClick={save} disabled={!valid}>
				{text("common.action.save")}
			</Button>
			<Button size="lg" variant="ghost" onClick={props.onClose}>
				{text("common.action.cancel")}
			</Button>
		</ActionForm>
	);
}
