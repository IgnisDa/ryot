import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, FieldMessage } from "@ryot-io/plugin-ui-sdk";

const PRECONDITIONS = [
	kernelMessage("client.backups.confirm.precondition.empty"),
	kernelMessage("client.backups.confirm.precondition.plugins"),
	kernelMessage("client.backups.confirm.precondition.integrations"),
	kernelMessage("client.backups.confirm.precondition.irreversible"),
];

export function BackupRestoreConfirmStep(props: {
	readonly pending: boolean;
	readonly disabled: boolean;
	readonly onBack: () => void;
	readonly onRestore: () => void;
	readonly failureDetail: Message | undefined;
}) {
	const t = useT();
	return (
		<div className="flex flex-col gap-4">
			<p className="text-body leading-6 text-text-muted">
				{t(kernelMessage("client.backups.confirm.intro"))}
			</p>
			<ul className="flex list-disc flex-col gap-2 pl-5 text-label text-text-muted marker:text-text-subtle">
				{PRECONDITIONS.map((line) => (
					<li key={line.key}>{t(line)}</li>
				))}
			</ul>
			{props.failureDetail === undefined ? null : (
				<FieldMessage>{t(props.failureDetail)}</FieldMessage>
			)}
			<div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-end">
				<Button
					type="button"
					variant="primary"
					className="sm:px-6"
					onClick={props.onRestore}
					disabled={props.disabled || props.pending}
				>
					{t(
						props.pending
							? kernelMessage("common.status.starting")
							: kernelMessage("client.backups.confirm.restore"),
					)}
				</Button>
				<Button
					type="button"
					variant="secondary"
					className="sm:px-6"
					onClick={props.onBack}
					disabled={props.pending}
					aria-label={t(kernelMessage("client.backups.confirm.back-aria"))}
				>
					{t(kernelMessage("common.action.back"))}
				</Button>
			</div>
		</div>
	);
}
