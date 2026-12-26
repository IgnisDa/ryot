import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { StatusMessage } from "@ryot-io/plugin-ui-sdk";

export function HistoryLoadFailed(props: { readonly retry: () => void }) {
	const t = useT();
	return (
		<StatusMessage
			tone="error"
			action={{ onClick: props.retry, label: t(kernelMessage("common.action.try-again")) }}
		>
			{t(kernelMessage("client.history.load-failed"))}
		</StatusMessage>
	);
}
