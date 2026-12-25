import {
	createRyotMutation,
	createRyotQuery,
	type RyotSubmission,
	type Text,
	useRyotSubmission,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import { Button, Dialog, MenuButton, type MenuItem, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ComponentProps, type RefObject, useState } from "react";

import {
	hasMediaCopySpecifications,
	MediaCopyDetails,
	mediaCopyFields,
	mediaCopyFormats,
} from "../../shared/media-copy";
import { mediaCopiesRecipe, type MediaCopyRow } from "../../shared/media-copy-recipes";
import type {
	MediaCopyWriteInput,
	MediaCopyWriteOutput,
} from "../../shared/media-ownership-operations";
import { mediaCopyWriteContract } from "../../shared/operation-contracts";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { useMediaCopy, useMediaMessages } from "../messages";
import { mediaCopyBooleanOptions, mediaCopyOption } from "./copy-fields";
import { MediaCopyVersion } from "./copy-presentation";
import type { MediaCursorPage } from "./cursor-page-state";
import { MediaCursorPages } from "./cursor-pages";

const writeCopy = createRyotMutation<
	RyotSubmission<
		MediaCopyWriteInput | { action: "add"; entityId: string; details: MediaCopyDetails }
	>,
	typeof MediaCopyWriteOutput.Type
>(({ input, client }) =>
	client.operations.invoke({
		submittedAt: input.submittedAt,
		contract: mediaCopyWriteContract,
		idempotencyKey: input.submissionId,
		input:
			input.input.action === "add" ? { ...input.input, copyId: input.submissionId } : input.input,
	}),
);

const titleCopiesQuery = createRyotQuery<
	{ entityId: string; after: null | string },
	MediaCursorPage<MediaCopyRow>
>(({ input, client }) =>
	client.data.query(
		mediaCopiesRecipe(client.pluginIdentity(PLUGIN_PACKAGE_ID)),
		{ entityId: input.entityId },
		{ pages: { copies: { limit: 30, after: input.after ?? undefined } } },
	),
);

type CopyAction = { action: "add" } | { row: MediaCopyRow; action: "edit" | "remove" };

type CopyDialog = Pick<
	ComponentProps<typeof Dialog>,
	"size" | "onClose" | "placement" | "closeLabel" | "triggerRef" | "description" | "dismissible"
>;

/** The menu item for the copies of a title someone owns, and the dialogs it opens. */
export function useMediaCopies(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly entityName: string;
	readonly entitySchemaSlug: string;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const { text, display } = useMediaCopy();
	const [open, setOpen] = useState(false);
	const [action, setAction] = useState<CopyAction>();
	const submission = useRyotSubmission(writeCopy);
	const abandon = () => {
		submission.abandon();
		setAction(undefined);
	};
	const start = (next: CopyAction) => {
		submission.abandon();
		setAction(next);
	};
	const [handled, setHandled] = useState(submission.data);
	if (submission.status === "idle" && submission.data !== handled) {
		setHandled(submission.data);
		if (submission.data !== undefined) {
			setAction(undefined);
		}
	}
	const dialog: CopyDialog = {
		size: "lg",
		triggerRef: props.triggerRef,
		dismissible: !submission.isPending,
		closeLabel: text("ownership.close"),
		description: display(props.entityName),
		placement: props.compact ? "sheet" : "center",
		onClose: () => {
			abandon();
			setOpen(false);
		},
	};
	const failure = submission.error ? text("ownership.failed") : undefined;
	const save = (details: MediaCopyDetails) => {
		if (submission.status === "retained") {
			const previous = submission.submission?.input;
			if (
				previous &&
				"details" in previous &&
				JSON.stringify(previous.details) === JSON.stringify(details)
			) {
				submission.retry();
				return;
			}
			submission.abandon();
		}
		if (action?.action === "add") {
			submission.submit({ details, action: "add", entityId: props.entityId });
		} else if (action?.action === "edit") {
			submission.submit({ details, action: "update", copyId: action.row.id });
		}
	};
	const item: MenuItem = {
		key: "copies",
		onSelect: () => setOpen(true),
		label: text("ownership.copies"),
	};
	const dialogs = (
		<>
			{open && action === undefined && (
				<Dialog
					{...dialog}
					title={text("ownership.copies")}
					footer={
						<Button onClick={() => start({ action: "add" })}>
							<AppIcon name="plus" />
							{text("ownership.add-copy")}
						</Button>
					}
				>
					<TitleCopies onAction={start} entityId={props.entityId} />
				</Dialog>
			)}
			{open && action?.action === "remove" && (
				<Dialog
					{...dialog}
					size="md"
					title={text("ownership.delete-title")}
					footer={
						<>
							<Button onClick={abandon} variant="secondary" disabled={submission.isPending}>
								{text("common.action.cancel")}
							</Button>
							<Button
								variant="danger"
								loading={submission.isPending}
								onClick={() =>
									submission.status === "retained"
										? submission.retry()
										: submission.submit({ action: "remove", copyId: action.row.id })
								}
							>
								{text("ownership.delete-copy")}
							</Button>
						</>
					}
				>
					<div className="grid gap-4">
						<MediaCopyVersion details={action.row.properties} />
						{failure && <StatusMessage tone="error">{failure}</StatusMessage>}
					</div>
				</Dialog>
			)}
			{open && action !== undefined && action.action !== "remove" && (
				<CopyEditor
					onSave={save}
					dialog={dialog}
					failure={failure}
					onCancel={abandon}
					compact={props.compact}
					pending={submission.isPending}
					entitySchemaSlug={props.entitySchemaSlug}
					initial={action.action === "add" ? {} : action.row.properties}
					title={text(action.action === "add" ? "ownership.add-copy" : "ownership.edit-copy")}
				/>
			)}
		</>
	);
	return { item, dialogs };
}

function TitleCopies(props: {
	readonly entityId: string;
	readonly onAction: (action: CopyAction) => void;
}) {
	const text = useMediaMessages();
	return (
		<MediaCursorPages
			assets={() => []}
			query={titleCopiesQuery}
			input={{ entityId: props.entityId }}
			getPageInput={(input, after) => ({ ...input, after })}
			copy={{
				empty: text("ownership.empty"),
				loading: { title: text("ownership.loading") },
				error: { title: text("ownership.load-failed") },
			}}
			renderItems={(items) => (
				<ul className="divide-y divide-border">
					{items.map((row) => (
						<li key={row.id} className="py-3.5">
							<MediaCopyVersion
								details={row.properties}
								actions={
									row.properties.origin === "integration" ? undefined : (
										<MenuButton
											label={text("ownership.copy-options")}
											items={[
												{
													key: "edit",
													icon: "pencil",
													label: text("ownership.edit-copy"),
													onSelect: () => props.onAction({ row, action: "edit" }),
												},
												{
													key: "remove",
													icon: "trash-2",
													destructive: true,
													label: text("ownership.delete-copy"),
													onSelect: () => props.onAction({ row, action: "remove" }),
												},
											]}
										/>
									)
								}
							/>
						</li>
					))}
				</ul>
			)}
		/>
	);
}

const copySections = [
	{ title: "ownership.copy-details", fields: ["format", "acquiredOn"] },
	{ title: "ownership.video-details", fields: ["resolution", "scanType", "hdr", "is3d"] },
	{
		title: "ownership.audio-details",
		fields: ["audioCodec", "audioSpatialFormat", "audioChannels"],
	},
] as const satisfies readonly { title: string; fields: readonly (keyof MediaCopyDetails)[] }[];

const copyFieldKeys: ReadonlySet<string> = new Set(copySections.flatMap(({ fields }) => fields));

const copyInputValue = (value: unknown) =>
	typeof value === "string" || typeof value === "boolean" ? String(value) : "";

const copyDetails = (initial: MediaCopyDetails, values: Readonly<Record<string, string>>) =>
	Schema.decodeResult(MediaCopyDetails)({
		...Object.fromEntries(Object.entries(initial).filter(([key]) => !copyFieldKeys.has(key))),
		...Object.fromEntries(
			copySections.flatMap(({ fields }) =>
				fields.flatMap((key) => {
					const value = values[key] ?? "";
					if (value === "") {
						return [];
					}
					return [[key, mediaCopyFields[key].type === "boolean" ? value === "true" : value]];
				}),
			),
		),
	});

function CopyEditor(props: {
	readonly title: Text;
	readonly compact: boolean;
	readonly pending: boolean;
	readonly dialog: CopyDialog;
	readonly onCancel: () => void;
	readonly entitySchemaSlug: string;
	readonly initial: MediaCopyDetails;
	readonly failure: Text | undefined;
	readonly onSave: (details: MediaCopyDetails) => void;
}) {
	const copy = useMediaCopy();
	const { text, local } = copy;
	const { initial, entitySchemaSlug } = props;
	const formats: readonly string[] = mediaCopyFormats(entitySchemaSlug);
	const offered = (key: string, value: string) =>
		key !== "format" || value === initial.format || formats.includes(value);
	const sections = copySections.filter(
		({ fields }) =>
			hasMediaCopySpecifications(entitySchemaSlug) ||
			fields.some((key) => key === "format" || initial[key] !== undefined),
	);
	const form = useAppForm({
		defaultValues: Object.fromEntries(
			copySections.flatMap(({ fields }) =>
				fields.map((key) => [key, copyInputValue(props.initial[key])]),
			),
		),
		onSubmit: ({ value }) => {
			const details = copyDetails(props.initial, value);
			return Effect.runPromise(
				Result.isSuccess(details) && !props.pending
					? Effect.sync(() => props.onSave(details.success))
					: Effect.void,
			);
		},
	});
	return (
		<form.AppForm>
			<Dialog
				{...props.dialog}
				title={props.title}
				footer={
					<>
						<Button variant="secondary" onClick={props.onCancel} disabled={props.pending}>
							{text("common.action.cancel")}
						</Button>
						<form.Subscribe
							selector={(state) => Result.isFailure(copyDetails(props.initial, state.values))}
						>
							{(invalid) => (
								<Button
									disabled={invalid}
									loading={props.pending}
									onClick={() => Effect.runFork(Effect.promise(() => form.handleSubmit()))}
								>
									{text("common.action.save")}
								</Button>
							)}
						</form.Subscribe>
					</>
				}
			>
				<Form form={form} label={props.title} className="grid gap-4">
					{sections.map(({ title, fields }) => (
						<fieldset key={title} disabled={props.pending} className="grid min-w-0 gap-3">
							<legend className="mb-3 text-label font-semibold text-text-muted">
								{text(title)}
							</legend>
							<div className={props.compact ? "grid grid-cols-2 gap-3" : "grid grid-cols-2 gap-4"}>
								{fields.map((key) => {
									const field = mediaCopyFields[key];
									const label = local(field.label);
									if (field.type === "enum" || field.type === "boolean") {
										const choices =
											field.type === "enum"
												? field.choices.values
														.filter(({ value }) => offered(key, value))
														.map((choice) => mediaCopyOption(choice, copy))
												: mediaCopyBooleanOptions(text);
										return (
											<form.Field key={key} name={key}>
												{(input) => (
													<input.Select
														label={label}
														choices={[
															{ value: "", label: text("ownership.unspecified") },
															...choices,
														]}
													/>
												)}
											</form.Field>
										);
									}
									return (
										<form.Field key={key} name={key}>
											{(input) => <input.TextField optional type="date" label={label} />}
										</form.Field>
									);
								})}
							</div>
						</fieldset>
					))}
					{props.failure && <StatusMessage tone="error">{props.failure}</StatusMessage>}
				</Form>
			</Dialog>
		</form.AppForm>
	);
}
