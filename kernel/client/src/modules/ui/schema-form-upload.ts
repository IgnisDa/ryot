import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyot } from "@ryot-io/plugin-client-sdk/react";
import type { SchemaFileUpload } from "@ryot-io/plugin-ui-sdk/schema-form";
import { Effect } from "effect";

export const useSchemaFileUpload = (): SchemaFileUpload => {
	const t = useT();
	const ryot = useRyot();
	return (request) =>
		Effect.runPromise(
			ryot.uploads.uploadTemporary(request).pipe(
				Effect.map((uploaded) => ({ kind: "uploaded", token: uploaded.token }) as const),
				Effect.orElseSucceed(
					() =>
						({
							kind: "failed",
							message: t(kernelMessage("client.ui.schema-form-upload.failed")),
						}) as const,
				),
			),
		);
};
