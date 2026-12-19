import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { ModalClose } from "@ryot-io/plugin-ui-sdk";
import type { ReactNode } from "react";

import { SheetModal } from "#/modules/ui/sheet-modal";

export function WizardShell(props: {
	readonly title: Text;
	readonly closeLabel: Text;
	readonly stepLabel: Message;
	readonly children: ReactNode;
	readonly onClose: () => void;
}) {
	const t = useT();
	return (
		<SheetModal label={props.title} onClose={props.onClose}>
			<div className="flex shrink-0 flex-col gap-1 border-b border-border px-4 py-3">
				<div className="flex items-center justify-between gap-3">
					<h2 className="text-heading font-semibold text-text">{props.title}</h2>
					<ModalClose label={props.closeLabel} />
				</div>
				<p className="text-label text-text-muted">{t(props.stepLabel)}</p>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="flex flex-col gap-4 p-4">{props.children}</div>
			</div>
		</SheetModal>
	);
}
