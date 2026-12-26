import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { type ReactNode, type RefObject, useId, useRef, useState } from "react";

import { Button } from "./button";
import { Dialog } from "./dialog";
import { TextField } from "./text-field";

export function DestructiveConfirmation(props: {
	readonly title: Text;
	readonly detail: Text;
	readonly pending?: boolean;
	readonly actionLabel: Text;
	readonly cancelLabel?: Text;
	readonly pendingLabel?: Text;
	readonly onClose: () => void;
	/** A choice that changes what is deleted. */
	readonly children?: ReactNode;
	readonly onConfirm: () => void;
	readonly actionDisabled?: boolean;
	readonly confirmationPhrase?: string;
	readonly errorMessage?: Text | undefined;
	readonly triggerRef?: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const pending = props.pending === true;
	const confirmationId = useId();
	const cancelRef = useRef<HTMLButtonElement>(null);
	const confirmationRef = useRef<HTMLInputElement>(null);
	const [confirmation, setConfirmation] = useState("");
	const requiresConfirmation = props.confirmationPhrase !== undefined;
	const confirmationMatches = !requiresConfirmation || confirmation === props.confirmationPhrase;

	return (
		<Dialog
			kind="alert"
			closeButton={false}
			title={props.title}
			dismissible={!pending}
			onClose={props.onClose}
			description={props.detail}
			triggerRef={props.triggerRef}
			closeLabel={t(kernelMessage("common.action.close"))}
			initialFocusRef={requiresConfirmation ? confirmationRef : cancelRef}
			footer={
				<>
					<Button ref={cancelRef} variant="ghost" disabled={pending} onClick={props.onClose}>
						{props.cancelLabel ?? t(kernelMessage("common.action.cancel"))}
					</Button>
					<Button
						variant="danger"
						onClick={props.onConfirm}
						disabled={pending || props.actionDisabled === true || !confirmationMatches}
					>
						{pending ? (props.pendingLabel ?? props.actionLabel) : props.actionLabel}
					</Button>
				</>
			}
		>
			{requiresConfirmation || props.errorMessage !== undefined || props.children ? (
				<div className="grid gap-3">
					{props.children}
					{requiresConfirmation ? (
						<label
							htmlFor={confirmationId}
							className="grid gap-1.5 text-label font-medium text-text"
						>
							{t(
								kernelMessage("ui.destructive-confirmation.type-to-confirm", {
									phrase: props.confirmationPhrase ?? "",
								}),
							)}
							<TextField
								autoComplete="off"
								disabled={pending}
								id={confirmationId}
								value={confirmation}
								ref={confirmationRef}
								className="w-full font-normal"
								onChange={(event) => setConfirmation(event.currentTarget.value)}
							/>
						</label>
					) : null}
					{props.errorMessage === undefined ? null : (
						<p role="alert" className="text-body text-danger">
							{props.errorMessage}
						</p>
					)}
				</div>
			) : undefined}
		</Dialog>
	);
}
