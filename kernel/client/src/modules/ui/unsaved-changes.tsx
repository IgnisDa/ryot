import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { DestructiveConfirmation } from "@ryot-io/plugin-ui-sdk";
import { useBlocker } from "@tanstack/react-router";

/** Asks before someone leaves a form with changes they have not saved. */
export function UnsavedChanges(props: { readonly dirty: boolean }) {
	const t = useT();
	const blocker = useBlocker({
		withResolver: true,
		shouldBlockFn: () => props.dirty,
		enableBeforeUnload: () => props.dirty,
	});
	return blocker.status === "blocked" ? (
		<DestructiveConfirmation
			pending={false}
			onClose={blocker.reset}
			onConfirm={blocker.proceed}
			title={t(kernelMessage("client.unsaved.title"))}
			detail={t(kernelMessage("client.unsaved.detail"))}
			actionLabel={t(kernelMessage("client.unsaved.discard"))}
			cancelLabel={t(kernelMessage("client.unsaved.keep-editing"))}
		/>
	) : null;
}
