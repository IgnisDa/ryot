import type { IngestionReadiness } from "@ryot-io/contract/modules/plugins/ingestion-readiness";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

import { ingestionBlockReasonMessage, ingestionBlockReasonsMessage } from "./run-presentation";

export const ingestionReadinessRequirement = (
	t: (message: Message) => Text,
	readiness: IngestionReadiness,
	scope: null | "user" | "system",
) =>
	readiness.ready
		? undefined
		: t(
				ingestionBlockReasonsMessage(
					readiness.blockReasons,
					kernelMessage("client.ui.wizard.service.installation-unavailable"),
					scope,
				),
			);

export function IngestionReadinessNotice(props: {
	readonly readiness: IngestionReadiness;
	readonly scope: null | "user" | "system";
	readonly settingsSchema: undefined | PropertySchema;
}) {
	const t = useT();
	return props.readiness.ready ? null : (
		<div role="status" className="text-body text-text-muted">
			<p className="font-medium">{t(kernelMessage("client.imports.setup-required"))}</p>
			{props.readiness.blockReasons.length === 0 ? (
				<p>{t(kernelMessage("client.ui.wizard.service.installation-unavailable"))}</p>
			) : null}
			<ul>
				{props.readiness.blockReasons.map((reason) => (
					<li key={`${reason.code}:${reason.key}`}>
						{t(
							ingestionBlockReasonMessage(
								reason,
								props.scope,
								props.settingsSchema?.fields[reason.key]?.label,
							),
						)}
					</li>
				))}
			</ul>
		</div>
	);
}
