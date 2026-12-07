import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { SchemaFileUpload } from "@ryot-io/plugin-ui-sdk/schema-form";

export const unsupportedFileUpload =
	(t: (message: Message) => Text): SchemaFileUpload =>
	() =>
		Promise.resolve({
			kind: "failed",
			message: t(kernelMessage("sdk.entity-editor.uploads-unsupported")),
		});
