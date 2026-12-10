import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { renderSchemaAsset } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Disclosure,
	DisclosurePanel,
	DisclosureTrigger,
	FieldMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import {
	type SchemaAssetUpload,
	type SchemaFileUpload,
	SchemaForm,
	type SchemaFormApi,
} from "@ryot-io/plugin-ui-sdk/schema-form";

import type { ImportWizardSource } from "#/modules/imports/source-selection";
import { schemaFormReorderFeedback } from "#/modules/ui/schema-form-feedback";

export function ImportInputStep(props: {
	readonly onBack: () => void;
	readonly form: SchemaFormApi;
	readonly onContinue: () => void;
	readonly source: ImportWizardSource;
	readonly uploadFile: SchemaFileUpload;
	readonly uploadAsset: SchemaAssetUpload;
	readonly failureDetail: string | undefined;
}) {
	const t = useT();
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-1">
				<h3 className="font-display text-heading font-semibold text-text">
					{t(props.source.name)}
				</h3>
				<p className="text-body leading-6 text-text-muted">{t(props.source.description)}</p>
			</div>
			{props.source.exportHelp === undefined ? null : (
				<ImportExportHelp help={props.source.exportHelp} />
			)}
			<SchemaForm
				form={props.form}
				onChange={() => undefined}
				uploadFile={props.uploadFile}
				uploadAsset={props.uploadAsset}
				renderAsset={renderSchemaAsset}
				schema={props.source.inputSchema}
				onReorder={schemaFormReorderFeedback}
			/>
			{props.failureDetail === undefined ? null : (
				<FieldMessage>{props.failureDetail}</FieldMessage>
			)}
			<div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-end">
				<Button type="button" variant="primary" className="sm:px-6" onClick={props.onContinue}>
					{t(kernelMessage("common.action.continue"))}
				</Button>
				<Button type="button" variant="secondary" className="sm:px-6" onClick={props.onBack}>
					{t(kernelMessage("common.action.back"))}
				</Button>
			</div>
		</div>
	);
}

function ImportExportHelp(props: { readonly help: NonNullable<ImportWizardSource["exportHelp"]> }) {
	const t = useT();
	const docsUrl = props.help.docsUrl;
	const helpLabel = t(kernelMessage("client.imports.input.help"));
	return (
		<Disclosure className="flex flex-col gap-2 border-y border-border py-3">
			<DisclosureTrigger label={helpLabel} className="justify-between">
				<span className="min-w-0 flex-1 text-body font-medium text-text">{helpLabel}</span>
			</DisclosureTrigger>
			<DisclosurePanel>
				<div className="flex flex-col gap-2">
					{(props.help.steps ?? []).map((step, index) => (
						<div key={step.key} className="flex gap-2">
							<span className="text-label tabular-nums text-text-subtle">
								{t(kernelMessage("client.imports.input.step-number", { position: index + 1 }))}
							</span>
							<span className="min-w-0 flex-1 text-label leading-5 text-text-muted">{t(step)}</span>
						</div>
					))}
					{docsUrl === undefined ? null : (
						<a
							href={docsUrl}
							target="_blank"
							rel="noreferrer"
							className="flex items-center gap-1.5 self-start py-1"
							aria-label={t(kernelMessage("client.imports.input.guide"))}
						>
							<span className="text-body font-medium text-accent-text">
								{t(kernelMessage("client.imports.input.guide"))}
							</span>
							<AppIcon size="sm" name="arrow-right" className="text-accent-text" />
						</a>
					)}
				</div>
			</DisclosurePanel>
		</Disclosure>
	);
}
