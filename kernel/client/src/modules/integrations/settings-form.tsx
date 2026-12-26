import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { renderSchemaAsset } from "@ryot-io/plugin-client-sdk/react";
import {
	type SchemaAssetUpload,
	type SchemaFileUpload,
	SchemaForm,
	type SchemaFormApi,
	type SchemaFormMode,
	type SchemaOAuthConnect,
} from "@ryot-io/plugin-ui-sdk/schema-form";

import { integrationLotDetail } from "#/modules/integrations/provider-selection";
import type { IntegrationProviderItem } from "#/modules/integrations/service";
import { schemaFormReorderFeedback } from "#/modules/ui/schema-form-feedback";

export function IntegrationSettingsForm(props: {
	readonly form: SchemaFormApi;
	readonly mode: SchemaFormMode;
	readonly uploadFile: SchemaFileUpload;
	readonly uploadAsset: SchemaAssetUpload;
	readonly connectOAuth: SchemaOAuthConnect;
	readonly provider: IntegrationProviderItem;
	readonly oauthDisabledReason: Text | undefined;
}) {
	const t = useT();
	return (
		<div className="flex flex-col gap-5">
			<div className="flex flex-col gap-1">
				<h3 className="text-heading font-semibold text-text">{t(props.provider.name)}</h3>
				<p className="text-body leading-6 text-text-muted">{t(props.provider.description)}</p>
			</div>
			{Object.keys(props.provider.settingsSchema.fields).length > 0 && (
				<SchemaForm
					mode={props.mode}
					form={props.form}
					onChange={() => undefined}
					uploadFile={props.uploadFile}
					uploadAsset={props.uploadAsset}
					renderAsset={renderSchemaAsset}
					connectOAuth={props.connectOAuth}
					onReorder={schemaFormReorderFeedback}
					schema={props.provider.settingsSchema}
					{...(props.oauthDisabledReason === undefined
						? {}
						: { oauthDisabledReason: props.oauthDisabledReason })}
				/>
			)}
			<div className="flex flex-col gap-2">
				<SchemaForm
					mode={props.mode}
					form={props.form}
					onChange={() => undefined}
					uploadFile={props.uploadFile}
					uploadAsset={props.uploadAsset}
					renderAsset={renderSchemaAsset}
					schema={props.provider.commonSchema}
					onReorder={schemaFormReorderFeedback}
					title={t(kernelMessage("client.integrations.settings-title"))}
				/>
				{props.mode === "create" && (
					<p className="text-label leading-5 text-text-muted">
						{t(integrationLotDetail(props.provider.lot))}
					</p>
				)}
			</div>
		</div>
	);
}
