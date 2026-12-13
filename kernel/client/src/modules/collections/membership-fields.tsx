import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { renderSchemaAsset, useSchemaAssetUpload } from "@ryot-io/plugin-client-sdk/react";
import {
	initialSchemaFormValues,
	SchemaForm,
	type SchemaFormApi,
	toSchemaFormPayload,
	useSchemaForm,
} from "@ryot-io/plugin-ui-sdk/schema-form";
import type { CollectionHeaderResult } from "@ryot-io/ryotql-recipes/collections";

import { schemaFormReorderFeedback } from "#/modules/ui/schema-form-feedback";
import { useSchemaFileUpload } from "#/modules/ui/schema-form-upload";
import { useFormSeed } from "#/modules/ui/use-form-seed";

const emptyMembershipSchema: PropertySchema = { fields: {} };

export const membershipSchema = (header: NonNullable<CollectionHeaderResult>) =>
	header.membershipPropertiesSchema ?? emptyMembershipSchema;

export const hasMembershipFields = (schema: PropertySchema) =>
	Object.keys(schema.fields).length > 0;

export function useMembershipForm(input: {
	readonly seedKey: string;
	readonly schema: PropertySchema;
	readonly onSubmit: (properties: unknown) => void;
	readonly properties: Parameters<typeof initialSchemaFormValues>[2];
}) {
	const form = useSchemaForm({
		schemas: [input.schema],
		onSubmit: (values) => input.onSubmit(toSchemaFormPayload(input.schema, values)),
	});
	useFormSeed(form, input.seedKey, () =>
		initialSchemaFormValues(input.schema, undefined, input.properties),
	);
	return form;
}

export function MembershipFields(props: {
	readonly disabled: boolean;
	readonly form: SchemaFormApi;
	readonly schema: PropertySchema;
}) {
	const uploadAsset = useSchemaAssetUpload();
	const uploadFile = useSchemaFileUpload();
	return (
		<fieldset disabled={props.disabled} className="min-w-0 border-0 p-0">
			<SchemaForm
				form={props.form}
				schema={props.schema}
				uploadFile={uploadFile}
				uploadAsset={uploadAsset}
				onChange={() => undefined}
				renderAsset={renderSchemaAsset}
				onReorder={schemaFormReorderFeedback}
			/>
		</fieldset>
	);
}
