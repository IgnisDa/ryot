import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Dialog, StatusMessage } from "@ryot-io/plugin-ui-sdk";

export function CollectionLoadDialog(props: {
	readonly title: Text;
	readonly failed: boolean;
	readonly missing: boolean;
	readonly closeLabel: Text;
	readonly onClose: () => void;
	readonly onRetry: () => void;
}) {
	const t = useT();
	return (
		<Dialog title={props.title} onClose={props.onClose} closeLabel={props.closeLabel}>
			{props.failed ? (
				<StatusMessage
					tone="error"
					action={{ onClick: props.onRetry, label: t(kernelMessage("common.action.try-again")) }}
				>
					{t(kernelMessage("renderer.collection-detail.load-failed"))}
				</StatusMessage>
			) : (
				<StatusMessage tone="pending">
					{t(
						props.missing
							? kernelMessage("client.collections.load.missing")
							: kernelMessage("client.collections.load.loading"),
					)}
				</StatusMessage>
			)}
		</Dialog>
	);
}
