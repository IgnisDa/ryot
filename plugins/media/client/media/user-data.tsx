import { isChangesConflict, RyotClientError } from "@ryot-io/plugin-client-sdk";
import {
	createRyotBackgroundSubmission,
	createRyotMutation,
	formatError,
	type RyotSubmission,
	submissionInvocation,
	useBackgroundSubmission,
	useEntityName,
	usePluginIdentity,
	useRyot,
	useRyotSchedule,
	useRyotSubmission,
	useShareAction,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import { EntitySchemaSlug } from "@ryot-io/plugin-kit/schema";
import {
	DestructiveConfirmation,
	MenuButton,
	type MenuItem,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { type RefObject, useEffect, useRef, useState } from "react";

import { mediaEntityEditors } from "../../shared/media-entity-editors";
import { mediaListViewSlug } from "../../shared/media-list-views";
import { mediaLibraryMemberEntitySchemaSlugs } from "../../shared/media-schema-slugs";
import type {
	MediaUserDataAction,
	MediaUserDataOutput,
} from "../../shared/media-user-data-operations";
import { mediaUserDataDestinationRecipe } from "../../shared/media-user-data-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import { mediaUserDataContract } from "../../shared/operation-contracts";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { type MediaText, useMediaMessageBuilder, useMediaMessages } from "../messages";
import { useMediaOpenLink } from "./primitives";
import { useMediaReminders } from "./reminders";
import { useMediaReportItem } from "./report";
import type { MediaEntitySummaryValue } from "./summary-state";

type MergeAction = Extract<MediaUserDataAction, { readonly action: "merge" }>;
type DeleteAction = Extract<MediaUserDataAction, { readonly entityId: string }>;
type MediaLibraryMemberEntitySchemaSlug = (typeof mediaLibraryMemberEntitySchemaSlugs)[number];

type MergeConfirmation = {
	readonly intent: MergeAction;
	readonly target: { readonly id: string; readonly name: string };
};

const mergeUserData = createRyotMutation<RyotSubmission<MergeAction>, MediaUserDataOutput>(
	({ input, client }) =>
		client.operations.invoke({
			refreshOnSuccess: false,
			contract: mediaUserDataContract,
			...submissionInvocation(input),
		}),
);

const deleteUserData = createRyotBackgroundSubmission({
	contract: mediaUserDataContract,
	label: (input: { readonly label: LocalMessage; readonly intent: DeleteAction }) => input.label,
	input: ({
		input,
		submittedAt,
		submissionId,
	}: RyotSubmission<{ readonly label: LocalMessage; readonly intent: DeleteAction }>) => ({
		...input.intent,
		submittedAt,
		submissionId,
	}),
});

const isMediaLibraryMemberSchemaSlug = (slug: string): slug is MediaLibraryMemberEntitySchemaSlug =>
	mediaLibraryMemberEntitySchemaSlugs.some((candidate) => candidate === slug);

/** A retained submission's outcome is unknown, so only it asks for a retry. */
const submissionErrorFallback = (text: MediaText, error: Error, retained: boolean) => {
	if (retained) {
		return error instanceof RyotClientError && error.reason === "transport"
			? text("user-data.error-transport")
			: text("user-data.error-retry");
	}
	const conflict = isChangesConflict(error) ? error.conflict : undefined;
	if (conflict === "state-conflict") {
		return text("user-data.error-state-conflict");
	}
	if (conflict === "entity-not-found") {
		return text("user-data.error-entity-not-found");
	}
	if (conflict === "child-mapping-conflict") {
		return text("user-data.error-child-mapping-conflict");
	}
	return text("user-data.error-failed");
};

export function MediaUserDataControl(props: {
	readonly media: MediaEntitySummaryValue;
	/** What else the title offers, before these; an item a title can't use is left out. */
	readonly items?: readonly (MenuItem | undefined)[];
	readonly triggerRef?: RefObject<null | HTMLButtonElement>;
}) {
	const { media } = props;
	const ownTriggerRef = useRef<null | HTMLButtonElement>(null);
	const triggerRef = props.triggerRef ?? ownTriggerRef;
	const t = useT();
	const text = useMediaMessages();
	const message = useMediaMessageBuilder();
	const name = useEntityName()(media);
	const reminders = useMediaReminders({ entityId: media.id });
	const share = useShareAction({ kind: "item", entityId: media.id });
	const report = useMediaReportItem(media.id);
	const identity = usePluginIdentity(PLUGIN_PACKAGE_ID);
	const client = useRyot();
	const schedule = useRyotSchedule();
	const submission = useRyotSubmission(mergeUserData);
	const [merging, setMerging] = useState<MergeConfirmation>();
	const [deleting, setDeleting] = useState<DeleteAction["action"]>();
	const search = useMediaOpenLink();
	const [pickerError, setPickerError] = useState<string | undefined>();
	const [isPicking, setIsPicking] = useState(false);
	const handledOutput = useRef<undefined | MediaUserDataOutput>(undefined);

	useEffect(() => {
		const output = submission.data;
		if (output === undefined || merging === undefined || handledOutput.current === output) {
			return;
		}
		handledOutput.current = output;
		client.navigation.replace({ kind: "entity", entityId: merging.target.id });
		schedule.run(client.mutationCompleted.refresh, () => undefined);
	}, [client, merging, schedule, submission.data]);

	const entitySchemaSlug = isMediaLibraryMemberSchemaSlug(media.schemaSlug)
		? media.schemaSlug
		: undefined;
	const resetSubmission = () => {
		submission.abandon();
		submission.reset();
	};
	const beginMerge = () => {
		if (entitySchemaSlug === undefined) {
			return;
		}
		setPickerError(undefined);
		setIsPicking(true);
		schedule.run(
			client.screens
				.pickEntity({
					own: {
						excluding: [media.id],
						title: message("user-data.merge-into", { name: media.name }),
					},
					schema: {
						slug: EntitySchemaSlug.make(entitySchemaSlug),
						owner: { kind: "plugin", pluginId: identity.pluginId },
					},
				})
				.pipe(
					Effect.flatMap((outcome) => {
						if (outcome.kind !== "selected") {
							return Effect.void;
						}
						const [targetId, ...others] = outcome.entityIds;
						if (targetId === undefined || others.length > 0) {
							return Effect.sync(() => setPickerError(text("user-data.pick-one")));
						}
						if (targetId === media.id) {
							return Effect.sync(() => setPickerError(text("user-data.pick-different")));
						}
						return client.data
							.query(
								mediaUserDataDestinationRecipe({
									reference: client.pluginIdentity(PLUGIN_PACKAGE_ID),
								}),
								{ entitySchemaSlug, entityId: targetId },
							)
							.pipe(
								Effect.flatMap((target) => {
									if (
										target === null ||
										target.entitySchemaSlug !== entitySchemaSlug ||
										target.entitySchemaPluginId !== identity.pluginId
									) {
										return Effect.sync(() => setPickerError(text("user-data.pick-same-type")));
									}
									resetSubmission();
									return Effect.sync(() =>
										setMerging({
											target: { id: target.id, name: target.name },
											intent: {
												action: "merge",
												entitySchemaSlug,
												mergeFrom: media.id,
												mergeInto: target.id,
											},
										}),
									);
								}),
							);
					}),
					Effect.catch(() => Effect.sync(() => setPickerError(text("user-data.picker-failed")))),
				),
			() => setIsPicking(false),
		);
	};
	const closeMerge = () => {
		setMerging(undefined);
		resetSubmission();
	};
	const confirmMerge = () => {
		if (merging === undefined || submission.isPending) {
			return;
		}
		if (submission.status === "retained") {
			submission.retry();
			return;
		}
		submission.reset();
		submission.submit(merging.intent);
	};
	const retained = submission.status === "retained";
	const errorMessage =
		submission.error === null
			? undefined
			: formatError(t, submission.error, submissionErrorFallback(text, submission.error, retained));
	const deletable = media.isCustom && Object.hasOwn(mediaEntityEditors, media.schemaSlug);

	return (
		<>
			<div className="flex min-h-11 items-center self-start pointer-coarse:min-h-12">
				<MenuButton
					trigger="toolbar"
					disabled={isPicking}
					triggerRef={triggerRef}
					label={text("summary.more-actions")}
					items={[
						...(props.items ?? []).filter((item) => item !== undefined),
						reminders.item,
						share,
						{
							key: "search",
							label: text("title.search-web"),
							onSelect: () =>
								search.openLink(`https://www.google.com/search?q=${encodeURIComponent(name)}`),
						},
						...(media.isCustom ? [] : [report]),
						...(entitySchemaSlug === undefined
							? []
							: [
									{ key: "merge", onSelect: beginMerge, label: text("user-data.merge") },
									{
										key: "remove",
										destructive: true,
										label: text("user-data.delete"),
										onSelect: () => setDeleting("remove"),
									},
								]),
						...(entitySchemaSlug === undefined || !deletable
							? []
							: [
									{
										key: "delete",
										destructive: true,
										label: text("title.delete"),
										onSelect: () => setDeleting("delete"),
									},
								]),
					]}
				/>
			</div>
			{reminders.error}
			{[pickerError, search.error].map((error) =>
				typeof error === "string" ? (
					<StatusMessage key={error} tone="error" className="text-label">
						{error}
					</StatusMessage>
				) : null,
			)}
			{deleting === undefined || entitySchemaSlug === undefined ? null : (
				<DeleteTitle
					name={name}
					triggerRef={triggerRef}
					onClose={() => setDeleting(undefined)}
					intent={{ entitySchemaSlug, action: deleting, entityId: media.id }}
				/>
			)}
			{merging === undefined || submission.data !== undefined ? null : (
				<DestructiveConfirmation
					onClose={closeMerge}
					triggerRef={triggerRef}
					onConfirm={confirmMerge}
					errorMessage={errorMessage}
					pending={submission.isPending}
					title={text("user-data.merge-title")}
					pendingLabel={text("user-data.merging")}
					detail={text("user-data.merge-detail", { name, target: merging.target.name })}
					actionLabel={text(retained ? "common.action.try-again" : "user-data.merge-action")}
				/>
			)}
		</>
	);
}

const deletedParts = (entitySchemaSlug: string) => {
	if (entitySchemaSlug === "show") {
		return "seasons" as const;
	}
	return entitySchemaSlug === "podcast" ? ("episodes" as const) : ("none" as const);
};

/** Confirms deleting someone's data on a title or the title itself, then goes back to its list. */
function DeleteTitle(props: {
	readonly name: string;
	readonly onClose: () => void;
	readonly intent: DeleteAction;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const { name, intent } = props;
	const text = useMediaMessages();
	const client = useRyot();
	const identity = usePluginIdentity(PLUGIN_PACKAGE_ID);
	const remove = useBackgroundSubmission(deleteUserData);
	const whole = intent.action === "delete";
	const leave = () => {
		props.onClose();
		const slug = mediaListViewSlug(intent.entitySchemaSlug);
		if (slug !== undefined) {
			client.navigation.replace({
				kind: "saved-view",
				reference: { slug, kind: "plugin", pluginId: identity.pluginId },
			});
		}
	};
	return (
		<DestructiveConfirmation
			onClose={props.onClose}
			pending={remove.isSending}
			triggerRef={props.triggerRef}
			pendingLabel={text("common.status.deleting")}
			title={text(whole ? "title.delete-title" : "user-data.delete-title")}
			actionLabel={text(whole ? "title.delete-action" : "user-data.delete-action")}
			errorMessage={remove.error === null ? undefined : text("record.delete-failed")}
			detail={
				whole
					? text("title.delete-detail", { name, parts: deletedParts(intent.entitySchemaSlug) })
					: text("user-data.delete-detail", { name })
			}
			onConfirm={() =>
				remove.submit(
					{
						intent,
						label: catalogMessage(whole ? "title.deleted" : "user-data.deleted", { name }),
					},
					{ onAccepted: leave },
				)
			}
		/>
	);
}
