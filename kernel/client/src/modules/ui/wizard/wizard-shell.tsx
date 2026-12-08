import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { Modal, ModalClose } from "@ryot-io/plugin-ui-sdk";
import type { ReactNode } from "react";

export function WizardShell(props: {
	readonly title: Text;
	readonly closeLabel: Text;
	readonly stepLabel: Message;
	readonly children: ReactNode;
	readonly onClose: () => void;
}) {
	const t = useT();
	return (
		<Modal
			label={props.title}
			onClose={props.onClose}
			containerClassName="md:items-center md:justify-center md:p-6"
			className="flex w-full flex-1 flex-col overflow-hidden bg-bg pt-[env(safe-area-inset-top)] md:max-h-[85%] md:max-w-2xl md:flex-initial md:rounded-xl md:border md:border-border md:bg-surface md:shadow-card md:pt-0"
		>
			<div className="flex shrink-0 flex-col gap-1 border-b border-border px-4 py-3">
				<div className="flex items-center justify-between gap-3">
					<h2 className="font-display text-heading text-text">{props.title}</h2>
					<ModalClose label={props.closeLabel} />
				</div>
				<p className="text-label text-text-subtle">{t(props.stepLabel)}</p>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="flex flex-col gap-4 p-4">{props.children}</div>
			</div>
		</Modal>
	);
}
