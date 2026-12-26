import { Capacitor } from "@capacitor/core";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PluginDeviceRequest } from "@ryot-io/plugin-client-contract";
import { Button, Dialog } from "@ryot-io/plugin-ui-sdk";

import { CaptureImage } from "#/modules/pages/capture/sheet";
import { useHostScreenSession } from "#/modules/ui/host-screen-session";

type ExportFileRequest = Extract<PluginDeviceRequest, { readonly action: "export-file" }>;

/** Shows a picture a kernel page made of itself, so saving it is the person's own choice. */
export function useExportedImage() {
	const t = useT();
	const { open, session } = useHostScreenSession<
		ExportFileRequest,
		{ readonly kind: "save" | "cancelled" }
	>({ kind: "cancelled" });
	const title = t(kernelMessage("common.action.save-image"));
	return {
		confirm: open,
		dialog:
			session === null ? null : (
				<Dialog
					size="lg"
					title={title}
					closeLabel={t(kernelMessage("common.action.close"))}
					onClose={() => session.complete({ kind: "cancelled" })}
					footer={
						<Button onClick={() => session.complete({ kind: "save" })}>
							{Capacitor.isNativePlatform() ? t(kernelMessage("common.action.share")) : title}
						</Button>
					}
				>
					<CaptureImage
						alt={title}
						image={session.request.source}
						className="mx-auto max-h-[60vh]"
					/>
				</Dialog>
			),
	};
}
