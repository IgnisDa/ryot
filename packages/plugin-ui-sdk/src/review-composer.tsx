import { type RatingScale, ratingScales } from "@ryot-io/contract/modules/events/rating-scale";
import {
	requireReviewContent,
	ReviewContent,
	type ReviewProperties,
} from "@ryot-io/contract/modules/events/review";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Schema } from "effect";
import { type ReactNode, type RefObject, useRef, useState } from "react";

import { Button } from "./button";
import { DestructiveConfirmation } from "./destructive-confirmation";
import { Dialog } from "./dialog";
import { Form, useAppForm } from "./form";
import { RatingInput, useRatingDraft } from "./rating";
import { StatusMessage } from "./status-message";
import { RowGroup } from "./surface";
import { SwitchRow } from "./switch-row";

const isReviewContent = Schema.is(ReviewContent.pipe(Schema.check(requireReviewContent)));

type ReviewValues = { readonly text: string; readonly isSpoiler: boolean };

export function ReviewComposer(props: {
	readonly title: Text;
	readonly canSave?: boolean;
	readonly isSending: boolean;
	readonly scale: RatingScale;
	readonly subject?: ReactNode;
	readonly onClose: () => void;
	readonly ratingOnly?: boolean;
	readonly errorMessage?: Text | undefined;
	readonly onDelete?: undefined | (() => void);
	readonly onSave: (review: ReviewContent) => void;
	readonly initial?: undefined | typeof ReviewProperties.Type;
	readonly triggerRef?: undefined | RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const [deletion, setDeletion] = useState<"closed" | "submitted" | "confirming">("closed");
	const deleteTrigger = useRef<HTMLButtonElement>(null);
	const ratingRef = useRef<HTMLInputElement>(null);
	const textRef = useRef<HTMLTextAreaElement>(null);
	const rating = useRatingDraft(props.initial?.rating, props.scale);
	const { onClose, isSending } = props;
	const save = props.ratingOnly ? "common.action.save" : "ui.review.save";
	const review = (values: ReviewValues) => {
		const hasText = !props.ratingOnly && values.text.trim().length > 0;
		const draft = {
			isSpoiler: hasText && values.isSpoiler,
			text: hasText ? values.text.trim() : null,
			rating: rating.result.valid ? rating.result.rating : null,
		};
		return {
			draft,
			hasText,
			hasContent: hasText || rating.draft.trim() !== "",
			canSave:
				props.canSave !== false && rating.result.valid && isReviewContent(draft) && !isSending,
		};
	};
	const form = useAppForm({
		defaultValues: {
			text: props.initial?.text ?? "",
			isSpoiler: props.initial?.isSpoiler ?? false,
		},
		onSubmit: ({ value }) => {
			const { draft, canSave } = review(value);
			if (canSave) {
				props.onSave(draft);
			}
		},
	});
	return (
		<Dialog
			onClose={onClose}
			title={props.title}
			dismissible={!isSending}
			closeLabel={t(kernelMessage(props.ratingOnly ? "common.action.close" : "ui.review.close"))}
			initialFocusRef={
				props.ratingOnly || ratingScales[props.scale].input === "number" ? ratingRef : textRef
			}
			{...(props.triggerRef === undefined ? {} : { triggerRef: props.triggerRef })}
			footer={
				<form.AppForm>
					<Button onClick={onClose} variant="secondary" disabled={isSending}>
						{t(kernelMessage("common.action.cancel"))}
					</Button>
					<form.Subscribe selector={(state) => state.values}>
						{(values) => (
							<form.SubmitButton disabled={!review(values).canSave}>
								{t(kernelMessage(isSending ? "common.status.saving" : save))}
							</form.SubmitButton>
						)}
					</form.Subscribe>
				</form.AppForm>
			}
		>
			<Form form={form} label={props.title} className="flex flex-col gap-4">
				{props.subject}
				{props.ratingOnly ? null : (
					<p className="text-label text-text-muted">{t(kernelMessage("ui.review.instructions"))}</p>
				)}
				<RatingInput
					scale={props.scale}
					inputRef={ratingRef}
					value={rating.draft}
					disabled={isSending}
					onChange={rating.setDraft}
					required={props.ratingOnly}
				/>
				{props.ratingOnly ? null : (
					<form.Field name="text">
						{(field) => (
							<field.TextArea
								rows={5}
								ref={textRef}
								disabled={isSending}
								label={t(kernelMessage("ui.review.text-label"))}
							/>
						)}
					</form.Field>
				)}
				<form.Subscribe selector={(state) => state.values}>
					{(values) => {
						const { hasText, hasContent } = review(values);
						return (
							<>
								{hasText ? (
									<form.Field name="isSpoiler">
										{(field) => (
											<RowGroup>
												<SwitchRow
													disabled={isSending}
													checked={field.value}
													onChange={field.handleChange}
													title={t(kernelMessage("ui.review.contains-spoilers"))}
												/>
											</RowGroup>
										)}
									</form.Field>
								) : null}
								{!props.ratingOnly && props.initial !== undefined && !hasContent ? (
									<StatusMessage tone="error">
										{t(kernelMessage("ui.review.content-required"))}
									</StatusMessage>
								) : null}
								{props.errorMessage && !isSending ? (
									<StatusMessage tone="error">{props.errorMessage}</StatusMessage>
								) : null}
								{props.onDelete ? (
									<Button
										ref={deleteTrigger}
										disabled={isSending}
										variant="dangerGhost"
										className="self-start"
										onClick={() => setDeletion("confirming")}
									>
										{t(kernelMessage("ui.review.delete"))}
									</Button>
								) : null}
							</>
						);
					}}
				</form.Subscribe>
			</Form>
			{deletion !== "closed" && props.onDelete ? (
				<DestructiveConfirmation
					pending={isSending}
					triggerRef={deleteTrigger}
					onClose={() => setDeletion("closed")}
					title={t(kernelMessage("ui.review.delete-title"))}
					actionLabel={t(kernelMessage("ui.review.delete"))}
					detail={t(kernelMessage("ui.review.delete-detail"))}
					pendingLabel={t(kernelMessage("common.status.deleting"))}
					onConfirm={() => {
						setDeletion("submitted");
						props.onDelete?.();
					}}
					errorMessage={deletion === "submitted" && !isSending ? props.errorMessage : undefined}
				/>
			) : null}
		</Dialog>
	);
}
