import { useT } from "@ryot-app/i18n/react";
import type { Text } from "@ryot-app/i18n/text";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { Dialog, StatusMessage } from "@ryot-app/plugin-ui-sdk";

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
					action={{ onClick: props.onRetry, label: t(kernelMessage("common.action.retry")) }}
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
