import type { Message } from "@ryot-app/i18n/message";
import type { Text } from "@ryot-app/i18n/text";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import type { SchemaFileUpload } from "@ryot-app/plugin-ui-sdk/schema-form";

export const unsupportedFileUpload =
	(t: (message: Message) => Text): SchemaFileUpload =>
	() =>
		Promise.resolve({
			kind: "failed",
			message: t(kernelMessage("sdk.entity-editor.uploads-unsupported")),
		});
