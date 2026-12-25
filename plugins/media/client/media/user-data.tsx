import { isChangesConflict, RyotClientError } from "@ryot-io/plugin-client-sdk";
import {
	createRyotMutation,
	formatError,
	type RyotSubmission,
	submissionInvocation,
	useEntityName,
	usePluginIdentity,
	useRyot,
	useRyotSchedule,
	useRyotSubmission,
	useShareAction,
	useT,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntitySchemaSlug } from "@ryot-io/plugin-kit/schema";
import { DestructiveConfirmation, MenuButton, type MenuItem } from "@ryot-io/plugin-ui-sdk";
import { type RefObject, useEffect, useRef, useState } from "react";

import { mediaLibraryMemberEntitySchemaSlugs } from "../../shared/media-schema-slugs";
import type {
	MediaUserDataAction,
	MediaUserDataOutput,
} from "../../shared/media-user-data-operations";
import { mediaUserDataDestinationRecipe } from "../../shared/media-user-data-recipes";
import { mediaUserDataContract } from "../../shared/operation-contracts";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { type MediaText, useMediaMessageBuilder, useMediaMessages } from "../messages";
import { useMediaReminders } from "./reminders";
import { useMediaReportItem } from "./report";
import type { MediaEntitySummaryValue } from "./summary-state";

type MergeAction = Extract<MediaUserDataAction, { readonly action: "merge" }>;
type RemoveAction = Extract<MediaUserDataAction, { readonly action: "remove" }>;
type MediaLibraryMemberEntitySchemaSlug = (typeof mediaLibraryMemberEntitySchemaSlugs)[number];

type UserDataConfirmation =
	| { readonly action: "remove"; readonly intent: RemoveAction }
	| {
			readonly action: "merge";
			readonly intent: MergeAction;
			readonly target: { readonly id: string; readonly name: string };
	  };

const mediaUserDataMutation = createRyotMutation<
	RyotSubmission<MediaUserDataAction>,
	MediaUserDataOutput
>(({ input, client }) =>
	client.operations.invoke({
		refreshOnSuccess: false,
		contract: mediaUserDataContract,
		...submissionInvocation(input),
	}),
);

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
	readonly items?: undefined | readonly MenuItem[];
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
	const submission = useRyotSubmission(mediaUserDataMutation);
	const [confirmation, setConfirmation] = useState<UserDataConfirmation>();
	const [pickerError, setPickerError] = useState<string | undefined>();
	const [isPicking, setIsPicking] = useState(false);
	const handledOutput = useRef<undefined | MediaUserDataOutput>(undefined);

	useEffect(() => {
		const output = submission.data;
		if (output === undefined || confirmation === undefined || handledOutput.current === output) {
			return;
		}
		handledOutput.current = output;
		if (confirmation.action === "merge") {
			client.navigation.replace({ kind: "entity", entityId: confirmation.target.id });
		}
		schedule.run(client.mutationCompleted.refresh, () => undefined);
	}, [client, confirmation, schedule, submission.data]);

	const entitySchemaSlug = isMediaLibraryMemberSchemaSlug(media.schemaSlug)
		? media.schemaSlug
		: undefined;
	const resetSubmission = () => {
		submission.abandon();
		submission.reset();
	};
	const beginRemove = () => {
		if (entitySchemaSlug === undefined) {
			return;
		}
		resetSubmission();
		setPickerError(undefined);
		setConfirmation({
			action: "remove",
			intent: { action: "remove", entitySchemaSlug, entityId: media.id },
		});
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
										setConfirmation({
											action: "merge",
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
	const closeConfirmation = () => {
		setConfirmation(undefined);
		resetSubmission();
	};
	const confirm = () => {
		if (confirmation === undefined || submission.isPending) {
			return;
		}
		if (submission.status === "retained") {
			submission.retry();
			return;
		}
		submission.reset();
		submission.submit(confirmation.intent);
	};
	const retained = submission.status === "retained";
	const errorMessage =
		submission.error === null
			? undefined
			: formatError(t, submission.error, submissionErrorFallback(text, submission.error, retained));
	const activeConfirmation = submission.data === undefined ? confirmation : undefined;

	return (
		<>
			<MenuButton
				disabled={isPicking}
				triggerRef={triggerRef}
				label={text("summary.more-actions")}
				items={[
					...(props.items ?? []),
					reminders.item,
					...(entitySchemaSlug === undefined
						? []
						: [
								{
									key: "remove",
									destructive: true,
									onSelect: beginRemove,
									label: text("user-data.delete"),
								},
								{ key: "merge", onSelect: beginMerge, label: text("user-data.merge") },
							]),
					share,
					...(media.isCustom ? [] : [report]),
				]}
			/>
			{reminders.error}
			{pickerError === undefined ? null : (
				<span role="alert" className="text-label text-danger">
					{pickerError}
				</span>
			)}
			{activeConfirmation === undefined ? null : (
				<DestructiveConfirmation
					onConfirm={confirm}
					triggerRef={triggerRef}
					onClose={closeConfirmation}
					errorMessage={errorMessage}
					pending={submission.isPending}
					pendingLabel={
						activeConfirmation.action === "remove"
							? text("user-data.deleting")
							: text("user-data.merging")
					}
					title={
						activeConfirmation.action === "remove"
							? text("user-data.delete-title")
							: text("user-data.merge-title")
					}
					detail={
						activeConfirmation.action === "remove"
							? text("user-data.delete-detail", { name })
							: text("user-data.merge-detail", { name, target: activeConfirmation.target.name })
					}
					actionLabel={
						activeConfirmation.action === "remove"
							? text(retained ? "common.action.try-again" : "user-data.delete-action")
							: text(retained ? "common.action.try-again" : "user-data.merge-action")
					}
				/>
			)}
		</>
	);
}
