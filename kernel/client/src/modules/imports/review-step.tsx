import { useFormatters, useT } from "@ryot-app/i18n/react";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import { Button, FieldMessage } from "@ryot-app/plugin-ui-sdk";
import type { SchemaFormValues } from "@ryot-app/plugin-ui-sdk/schema-form";
import { toSchemaFormPayload } from "@ryot-app/plugin-ui-sdk/schema-form";

import {
	importSourceInputShape,
	type ImportWizardSource,
} from "#/modules/imports/source-selection";
import { SchemaReviewRowList, schemaReviewRows } from "#/modules/ui/review-rows";

import { SelectedImportReadiness } from "./selected-readiness";

export function ImportReviewStep(props: {
	readonly pending: boolean;
	readonly onBack: () => void;
	readonly onStart: () => void;
	readonly values: SchemaFormValues;
	readonly source: ImportWizardSource;
	readonly failureDetail: string | undefined;
}) {
	const t = useT();
	const formatters = useFormatters();
	const rows = schemaReviewRows(formatters, t, props.source.inputSchema, props.values);
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
				<div className="flex items-center justify-between gap-3">
					<span className="min-w-0 flex-1 truncate text-base font-semibold text-text">
						{t(props.source.name)}
					</span>
					<span className="rounded-full border border-border-strong px-2 py-0.5 text-[11px] font-medium text-text-muted">
						{importSourceInputShape(t, formatters, props.source.inputSchema)}
					</span>
				</div>
				<SchemaReviewRowList rows={rows} />
			</div>
			<p className="text-sm leading-6 text-text-muted">
				{t(kernelMessage("client.imports.review.undoable-note"))}
			</p>
			{props.failureDetail === undefined ? null : (
				<FieldMessage>{props.failureDetail}</FieldMessage>
			)}
			<div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-end">
				<SelectedImportReadiness
					reference={props.source.reference}
					settings={toSchemaFormPayload(props.source.inputSchema, props.values)}
				>
					{(ready) => (
						<Button
							type="button"
							variant="primary"
							className="sm:px-6"
							onClick={props.onStart}
							disabled={props.pending || !ready}
						>
							{t(
								props.pending
									? kernelMessage("common.status.starting")
									: kernelMessage("client.imports.review.start"),
							)}
						</Button>
					)}
				</SelectedImportReadiness>
				<Button
					type="button"
					variant="secondary"
					className="sm:px-6"
					onClick={props.onBack}
					disabled={props.pending}
				>
					{t(kernelMessage("common.action.back"))}
				</Button>
			</div>
		</div>
	);
}
