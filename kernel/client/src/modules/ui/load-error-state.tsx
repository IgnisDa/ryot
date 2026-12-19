import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, EmptyState } from "@ryot-io/plugin-ui-sdk";

export function LoadErrorState(props: {
	readonly title: Text;
	readonly detail: Text;
	readonly onRetry: undefined | (() => void);
}) {
	const t = useT();
	return (
		<EmptyState
			tone="danger"
			title={props.title}
			description={props.detail}
			action={
				props.onRetry === undefined ? undefined : (
					<Button type="button" variant="secondary" onClick={props.onRetry}>
						{t(kernelMessage("common.action.try-again"))}
					</Button>
				)
			}
		/>
	);
}
