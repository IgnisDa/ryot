import type { JsonValue } from "@ryot-io/contract/schema/json";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Text } from "@ryot-io/i18n/text";
import { ActionForm, Button } from "@ryot-io/plugin-ui-sdk";
import {
	initialSchemaFormValues,
	SchemaForm,
	toSchemaFormPayload,
	useSchemaForm,
} from "@ryot-io/plugin-ui-sdk/schema-form";
import type { ReactNode } from "react";

import { useSchemaFileUpload } from "#/modules/ui/schema-form-upload";
import { useFormSeed } from "#/modules/ui/use-form-seed";

export function PluginConfigForm(props: {
	readonly seedKey: string;
	readonly pending: boolean;
	readonly submitLabel: Text;
	readonly pendingLabel: Text;
	readonly actions?: ReactNode;
	readonly schema: PropertySchema;
	readonly submitClassName?: string;
	readonly stored?: Readonly<Record<string, JsonValue>>;
	readonly onSubmit: (config: Record<string, JsonValue>) => void;
}) {
	const uploadFile = useSchemaFileUpload();
	const mode = props.stored === undefined ? "create" : "edit";
	const initialValues = () => initialSchemaFormValues(props.schema, undefined, props.stored);
	const form = useSchemaForm({
		mode,
		schemas: [props.schema],
		onSubmit: (values) =>
			props.onSubmit(toSchemaFormPayload(props.schema, values, mode, initialValues())),
	});
	useFormSeed(form, props.seedKey, initialValues);
	return (
		<ActionForm
			label={props.submitLabel}
			className="flex flex-col gap-4"
			onSubmit={() => void form.handleSubmit()}
		>
			<fieldset disabled={props.pending}>
				<SchemaForm
					mode={mode}
					form={form}
					onChange={() => {}}
					schema={props.schema}
					uploadFile={uploadFile}
				/>
			</fieldset>
			<div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-end">
				<Button
					variant="primary"
					disabled={props.pending}
					onClick={() => void form.handleSubmit()}
					className={props.submitClassName ?? "sm:px-6"}
				>
					{props.pending ? props.pendingLabel : props.submitLabel}
				</Button>
				{props.actions}
			</div>
		</ActionForm>
	);
}
