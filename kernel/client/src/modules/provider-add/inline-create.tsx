import type {
	EntityEditorSaveOutput,
	EntityEditorSaveRequest,
	EntityEditorSaveSubmission,
} from "@ryot-io/contract/modules/entities/editor";
import type { EntityEditorDeclaration } from "@ryot-io/contract/modules/plugins/manifest/entity-schemas";
import type { EntitySchemaReference } from "@ryot-io/contract/modules/plugins/references";
import type { EntityId } from "@ryot-io/contract/schema/brands";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { retryableEntityEditorSaveRequest } from "@ryot-io/plugin-client-sdk/entity-editor/request";
import { ActionForm, Button, Field, StatusMessage, TextField } from "@ryot-io/plugin-ui-sdk";
import { submitForm } from "@ryot-io/plugin-ui-sdk/form";
import {
	initialSchemaFormValues,
	type SchemaAssetRenderer,
	type SchemaAssetUpload,
	type SchemaFileUpload,
	SchemaForm,
	type SchemaFormValues,
	toSchemaFormPayload,
	useSchemaForm,
} from "@ryot-io/plugin-ui-sdk/schema-form";
import { Effect } from "effect";
import { useRef, useState } from "react";

import type { ProviderAddLoadError } from "#/modules/provider-add/service";
import { schemaFormReorderFeedback } from "#/modules/ui/schema-form-feedback";
import { SheetFooter } from "#/modules/ui/sheet-modal";
import { useFormSeed } from "#/modules/ui/use-form-seed";

type CreateStatus =
	| { readonly kind: "idle" }
	| { readonly kind: "saving" }
	| { readonly kind: "error"; readonly message: Text };

export function InlineEntityCreate(props: {
	readonly onBack: () => void;
	readonly initialName: string;
	readonly uploadFile: SchemaFileUpload;
	readonly schema: EntitySchemaReference;
	readonly uploadAsset: SchemaAssetUpload;
	readonly renderAsset: SchemaAssetRenderer;
	readonly onCreated: (entityId: EntityId) => void;
	readonly create: (
		request: EntityEditorSaveRequest,
	) => Effect.Effect<EntityEditorSaveOutput, ProviderAddLoadError>;
	readonly definition: {
		readonly name: Message;
		readonly propertiesSchema: PropertySchema;
		readonly editor: null | EntityEditorDeclaration;
	};
}) {
	const t = useT();
	const { editor, propertiesSchema } = props.definition;
	const definitionName = t(editor?.createTitle ?? props.definition.name);
	const [name, setName] = useState(props.initialName);
	const [nameError, setNameError] = useState<string>();
	const [status, setStatus] = useState<CreateStatus>({ kind: "idle" });
	const attempt = useRef<undefined | EntityEditorSaveRequest>(undefined);

	const submit = (values: SchemaFormValues) => {
		if (name.trim() === "") {
			setNameError(t(kernelMessage("sdk.entity-editor.name-required")));
			return;
		}
		setNameError(undefined);
		setStatus({ kind: "saving" });
		const submission: EntityEditorSaveSubmission = {
			action: "save",
			name: name.trim(),
			relationships: [],
			target: { kind: "create" },
			entitySchema: props.schema,
			properties: toSchemaFormPayload(propertiesSchema, values),
		};
		const request = retryableEntityEditorSaveRequest(attempt.current, submission, new Date());
		attempt.current = request;
		void Effect.runPromise(
			Effect.gen(function* () {
				const output = yield* props
					.create(request)
					.pipe(
						Effect.orElseSucceed((): EntityEditorSaveOutput => ({
							kind: "invalid",
							reason: kernelMessage("client.provider-add.create.failed"),
						})),
					);
				if (output.kind === "saved") {
					props.onCreated(output.entityId);
					return;
				}
				setStatus({
					kind: "error",
					message:
						output.kind === "invalid"
							? t(output.reason)
							: t(kernelMessage("client.provider-add.create.failed")),
				});
			}),
		);
	};

	const form = useSchemaForm({ onSubmit: submit, schemas: [propertiesSchema] });
	useFormSeed(form, "inline-create", () => initialSchemaFormValues(propertiesSchema));

	return (
		<ActionForm
			label={definitionName}
			onSubmit={() => submitForm(form)}
			className="flex min-h-0 flex-1 flex-col"
		>
			<div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4">
				<h2 className="text-body font-semibold text-text">{definitionName}</h2>
				<Field error={nameError} label={t(kernelMessage("client.provider-add.create.name"))}>
					{(control) => (
						<TextField
							{...control}
							autoFocus
							value={name}
							onChange={(event) => setName(event.currentTarget.value)}
						/>
					)}
				</Field>
				<SchemaForm
					form={form}
					schema={propertiesSchema}
					onChange={() => undefined}
					uploadFile={props.uploadFile}
					hidden={editor?.providerFields}
					leading={editor?.leadingFields}
					uploadAsset={props.uploadAsset}
					renderAsset={props.renderAsset}
					onReorder={schemaFormReorderFeedback}
				/>
				{status.kind === "error" ? (
					<StatusMessage tone="error">{status.message}</StatusMessage>
				) : null}
			</div>
			<SheetFooter>
				<Button variant="ghost" onClick={props.onBack} disabled={status.kind === "saving"}>
					{t(kernelMessage("common.action.back"))}
				</Button>
				<Button onClick={() => submitForm(form)} loading={status.kind === "saving"}>
					{t(kernelMessage("client.provider-add.create.submit"))}
				</Button>
			</SheetFooter>
		</ActionForm>
	);
}
