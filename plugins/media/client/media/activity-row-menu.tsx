import { useBackgroundSubmission, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import {
	Checkbox,
	DestructiveConfirmation,
	MenuButton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { createContext, type RefObject, useContext, useRef, useState } from "react";

import { mediaActivityPatchableKeys } from "../../shared/media-activity-fields";
import { catalogMessage } from "../../shared/messages.generated";
import { type MediaText, useMediaCopy, useMediaMessages } from "../messages";
import { mediaReviewOccurrenceChoiceLabel } from "./activity-copy";
import { MediaActivityEditSheet } from "./activity-log/edit-sheet";
import { deleteActivitySubmission } from "./activity-log/queries";
import {
	type ActivityEditIntent,
	eventPrecondition,
	type MediaActivityLogger,
} from "./activity-log/state";
import { useStoredWatches } from "./activity-log/stored-watches";
import type {
	MediaActivityEventRef,
	MediaActivityReviewRow,
	MediaActivityRowBase,
} from "./activity-timeline";
import { deleteReviewSubmission, MediaReviewEditForm } from "./review";
import { reviewLinksQuery } from "./review-about";
import { useTitleArguments } from "./title-name";

type MediaActivityActions = {
	readonly entityId: string;
	readonly compact: boolean;
	readonly logger: undefined | MediaActivityLogger;
};

export const MediaActivityActionsContext = createContext<undefined | MediaActivityActions>(
	undefined,
);

const EDIT_INTENTS: Partial<Record<string, ActivityEditIntent>> = {
	item: "finished",
	watch: "episode",
	progress: "progress",
	completion: "finished",
};

const isReviewRow = (row: MediaActivityRowBase): row is MediaActivityReviewRow<unknown> =>
	row.type === "review" && "event" in row;

const failureMessage = (text: MediaText, error: null | Error) =>
	error === null ? undefined : text("record.delete-failed");

type WatchRowSubject = {
	readonly dateKey: string;
	readonly events: readonly MediaActivityEventRef[];
};

/** The records a menu acts on: those the row holds, or watches read once an action needs them. */
type MenuRecords =
	| { readonly kind: "held"; readonly events: readonly MediaActivityEventRef[] }
	| { readonly day: string; readonly kind: "stored"; readonly episodeIds: readonly string[] };

const recordsOfEpisodes = (row: WatchRowSubject, episodeIds: readonly string[]): MenuRecords =>
	row.events.length === 0
		? { episodeIds, kind: "stored", day: row.dateKey }
		: { kind: "held", events: row.events.filter(({ entityId }) => episodeIds.includes(entityId)) };

/** Edit and delete for one episode of a watch row that names several. */
export function MediaActivityEpisodeMenu(props: {
	readonly episodeId: string;
	readonly row: WatchRowSubject;
}) {
	return <RecordsMenu intent="episode" records={recordsOfEpisodes(props.row, [props.episodeId])} />;
}

const isWatchRow = (
	row: MediaActivityRowBase,
): row is WatchRowSubject &
	MediaActivityRowBase & { readonly episodes: readonly { readonly id: string }[] } =>
	row.type === "watch" && "episodes" in row;

/** Edit and delete for a row that maps to stored records; rows without records get nothing. */
export function MediaActivityRowMenu(props: { readonly row: MediaActivityRowBase }) {
	const { row } = props;
	const events = row.events ?? [];
	if (isReviewRow(row)) {
		return <ReviewMenu row={row} />;
	}
	if (isWatchRow(row) && events.length === 0) {
		return (
			<RecordsMenu
				intent={row.episodes.length === 1 ? "episode" : undefined}
				records={recordsOfEpisodes(
					row,
					row.episodes.map(({ id }) => id),
				)}
			/>
		);
	}
	return (
		<RecordsMenu
			records={{ events, kind: "held" }}
			intent={events.length - (row.absorbed ?? 0) === 1 ? EDIT_INTENTS[row.type] : undefined}
		/>
	);
}

export function DeleteRecords(props: {
	readonly onClose: () => void;
	/** Names the finished delete; what was deleted by default. */
	readonly label?: LocalMessage;
	readonly events: readonly MediaActivityEventRef[];
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const copy = useMediaCopy();
	const { text } = copy;
	const title = useTitleArguments();
	const remove = useBackgroundSubmission(deleteActivitySubmission);
	const eventIds = props.events.map(({ id }) => id);
	const links = useRyotQuery(reviewLinksQuery, { eventIds });
	const [withReviews, setWithReviews] = useState(false);
	const [only] = props.events;
	const count = eventIds.length;
	const [occurrence] = links.data?.occurrences ?? [];
	const reviews = links.data?.reviews ?? [];
	const written = reviews.some((review) => (review.text ?? "") !== "");
	return (
		<DestructiveConfirmation
			onClose={props.onClose}
			pending={remove.isSending}
			triggerRef={props.triggerRef}
			pendingLabel={text("common.status.deleting")}
			errorMessage={failureMessage(text, remove.error)}
			actionLabel={text("record.delete-records", { count })}
			title={text("record.delete-records-title", { count })}
			detail={
				count > 1 || occurrence === undefined
					? text("record.delete-records-detail", { count })
					: mediaReviewOccurrenceChoiceLabel(copy, occurrence)
			}
			onConfirm={() =>
				remove.submit(
					{
						eventIds,
						withReviews: withReviews && reviews.length > 0,
						label: props.label ?? catalogMessage("record.deleted", { count, ...title }),
						...(count === 1 && only !== undefined
							? { expected: eventPrecondition(only, mediaActivityPatchableKeys) }
							: {}),
					},
					{ onAccepted: props.onClose },
				)
			}
		>
			{reviews.length === 0 ? null : (
				<Checkbox
					checked={withReviews}
					onChange={setWithReviews}
					disabled={remove.isSending}
					label={text("record.delete-reviews", {
						count: reviews.length,
						kind: written ? "review" : "rating",
					})}
				/>
			)}
		</DestructiveConfirmation>
	);
}

function ActionsMenu(props: {
	readonly editable: boolean;
	readonly disabled?: boolean;
	readonly onEdit: () => void;
	readonly onDelete: () => void;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const text = useMediaMessages();
	return (
		<MenuButton
			triggerRef={props.triggerRef}
			label={text("record.actions")}
			disabled={props.disabled === true}
			items={[
				...(props.editable
					? [{ key: "edit", onSelect: props.onEdit, label: text("record.edit") }]
					: []),
				{
					key: "delete",
					destructive: true,
					onSelect: props.onDelete,
					label: text("common.action.delete"),
				},
			]}
		/>
	);
}

function DeleteReview(props: {
	readonly eventId: string;
	readonly onClose: () => void;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const text = useMediaMessages();
	const title = useTitleArguments();
	const remove = useBackgroundSubmission(deleteReviewSubmission);
	return (
		<DestructiveConfirmation
			onClose={props.onClose}
			pending={remove.isSending}
			triggerRef={props.triggerRef}
			title={text("record.delete-review-title")}
			actionLabel={text("record.delete-review")}
			detail={text("record.delete-review-detail")}
			pendingLabel={text("common.status.deleting")}
			errorMessage={failureMessage(text, remove.error)}
			onConfirm={() =>
				remove.submit(
					{ eventId: props.eventId, label: catalogMessage("record.review-deleted", title) },
					{ onAccepted: props.onClose },
				)
			}
		/>
	);
}

function ReviewMenu(props: { readonly row: MediaActivityReviewRow<unknown> }) {
	const { row } = props;
	const actions = useContext(MediaActivityActionsContext);
	const triggerRef = useRef<null | HTMLButtonElement>(null);
	const [open, setOpen] = useState<"edit" | "delete" | undefined>(undefined);
	const close = () => setOpen(undefined);
	if (actions === undefined) {
		return null;
	}
	return (
		<>
			<ActionsMenu
				editable
				triggerRef={triggerRef}
				onEdit={() => setOpen("edit")}
				onDelete={() => setOpen("delete")}
			/>
			{open === "delete" ? (
				<DeleteReview onClose={close} eventId={row.event.id} triggerRef={triggerRef} />
			) : null}
			{open === "edit" ? (
				<MediaReviewEditForm
					onClose={close}
					record={row.event}
					triggerRef={triggerRef}
					logger={actions.logger}
					position={row.position}
					entityId={actions.entityId}
					subjectLabel={row.subjectLabel}
					initial={{
						rating: row.rating ?? null,
						text: row.body?.text ?? null,
						isSpoiler: row.body?.isSpoiler ?? false,
					}}
				/>
			) : null}
		</>
	);
}

function RecordsMenu(props: {
	readonly records: MenuRecords;
	readonly intent: undefined | ActivityEditIntent;
}) {
	const { intent, records } = props;
	const text = useMediaMessages();
	const stored = useStoredWatches();
	const actions = useContext(MediaActivityActionsContext);
	const triggerRef = useRef<null | HTMLButtonElement>(null);
	const [open, setOpen] = useState<
		| undefined
		| {
				readonly action: "edit" | "delete";
				readonly events: readonly [MediaActivityEventRef, ...MediaActivityEventRef[]];
		  }
	>(undefined);
	if (actions === undefined || (records.kind === "held" && records.events.length === 0)) {
		return null;
	}
	const { logger } = actions;
	const close = () => setOpen(undefined);
	const act = (action: "edit" | "delete") => {
		const show = ([first, ...rest]: readonly MediaActivityEventRef[]) =>
			setOpen(first === undefined ? undefined : { action, events: [first, ...rest] });
		if (records.kind === "held") {
			show(records.events);
			return;
		}
		stored.read(records.episodeIds, (watches) =>
			show(
				watches.filter(
					({ day, eventSchemaSlug }) => eventSchemaSlug === "complete" && day === records.day,
				),
			),
		);
	};
	return (
		<>
			<ActionsMenu
				triggerRef={triggerRef}
				onEdit={() => act("edit")}
				onDelete={() => act("delete")}
				disabled={stored.status === "reading"}
				editable={intent !== undefined && logger !== undefined}
			/>
			{stored.status === "failed" ? (
				<StatusMessage tone="error">{text("section.load-failed")}</StatusMessage>
			) : null}
			{open?.action === "delete" ? (
				<DeleteRecords onClose={close} events={open.events} triggerRef={triggerRef} />
			) : null}
			{open?.action === "edit" && intent !== undefined && logger !== undefined ? (
				<MediaActivityEditSheet
					intent={intent}
					logger={logger}
					onClose={close}
					record={open.events[0]}
					triggerRef={triggerRef}
					compact={actions.compact}
					entityId={actions.entityId}
				/>
			) : null}
		</>
	);
}
