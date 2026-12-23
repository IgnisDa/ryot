import type { IngestionReadiness } from "@ryot-io/contract/modules/plugins/ingestion-readiness";
import {
	type DeclarationReference,
	sameDeclaration,
} from "@ryot-io/contract/modules/plugins/references";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { type RyotQueryResult, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { evaluateImportSourceReadiness } from "@ryot-io/ryotql-recipes/import-sources";
import { Result } from "effect";
import type { ReactNode } from "react";

import { IngestionReadinessNotice } from "./readiness-presentation";
import { importSourcesQuery } from "./service";

export type SelectedReadinessProps = {
	readonly reference: DeclarationReference;
	readonly children: (ready: boolean) => ReactNode;
	readonly settings: Readonly<Record<string, unknown>>;
};

export function SelectedImportReadiness(props: SelectedReadinessProps) {
	const query = useRyotQuery(importSourcesQuery);
	const source = query.data?.find((item) => sameDeclaration(item.reference, props.reference));
	const evaluation = Result.try(() =>
		source === undefined ? undefined : evaluateImportSourceReadiness(source, props.settings),
	);
	return (
		<SelectedReadiness
			query={query}
			scope={source?.pluginScope}
			settingsSchema={source?.inputSchema}
			readiness={Result.getOrUndefined(evaluation)}
			evaluationFailed={Result.isFailure(evaluation)}
			missingLabel={kernelMessage("client.imports.source-missing")}
		>
			{props.children}
		</SelectedReadiness>
	);
}

export function SelectedReadiness(props: {
	readonly missingLabel: Message;
	readonly evaluationFailed: boolean;
	readonly children: (ready: boolean) => ReactNode;
	readonly readiness: undefined | IngestionReadiness;
	readonly settingsSchema: undefined | PropertySchema;
	readonly scope: null | "user" | "system" | undefined;
	readonly query: Pick<RyotQueryResult<unknown>, "status" | "refetch" | "isFetching">;
}) {
	const t = useT();
	const { query, readiness } = props;
	const failed = query.status === "error" || props.evaluationFailed;
	let notice: ReactNode;
	if (failed) {
		notice = (
			<StatusMessage
				tone="error"
				className="text-body"
				action={{ onClick: query.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.imports.setup-check-failed"))}
			</StatusMessage>
		);
	} else if (readiness === undefined) {
		notice = (
			<StatusMessage tone="pending" className="text-body">
				{t(
					query.status === "success"
						? props.missingLabel
						: kernelMessage("client.imports.checking-setup"),
				)}
			</StatusMessage>
		);
	} else {
		notice = (
			<IngestionReadinessNotice
				readiness={readiness}
				scope={props.scope ?? null}
				settingsSchema={props.settingsSchema}
			/>
		);
	}
	return (
		<>
			{notice}
			{failed || readiness?.ready === true ? null : (
				<Button variant="secondary" onClick={query.refetch} disabled={query.isFetching}>
					{t(kernelMessage("client.imports.check-setup-again"))}
				</Button>
			)}
			{props.children(
				query.status === "success" &&
					!query.isFetching &&
					!props.evaluationFailed &&
					readiness?.ready === true,
			)}
		</>
	);
}
