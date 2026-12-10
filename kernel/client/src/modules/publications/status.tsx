import { PublicationId } from "@ryot-io/contract/schema/brands";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Badge } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { PublicationSummary } from "@ryot-io/ryotql-recipes/publications";

import { publicationStatusQuery } from "./service";

const attentionMessages = {
	"page-unavailable": kernelMessage("client.publications.status.attention.page-unavailable"),
	"bindings-invalid": kernelMessage("client.publications.status.attention.bindings-invalid"),
	"page-needs-update": kernelMessage("client.publications.status.attention.page-needs-update"),
	"source-unavailable": kernelMessage("client.publications.status.attention.source-unavailable"),
	"snapshot-too-large": kernelMessage("client.publications.status.attention.snapshot-too-large"),
	"dependency-unavailable": kernelMessage(
		"client.publications.status.attention.dependency-unavailable",
	),
	"snapshot-needs-refresh": kernelMessage(
		"client.publications.status.attention.snapshot-needs-refresh",
	),
} as const;

export function PublicationHeader(props: {
	readonly heading: "h2" | "h3";
	readonly publication: PublicationSummary;
}) {
	const t = useT();
	const { publication } = props;
	const Heading = props.heading;
	const active = publication.revokedAt === null;
	return (
		<div className="flex items-start gap-3">
			<AppIcon size="lg" name={publication.icon} className="mt-0.5 shrink-0 text-text-muted" />
			<div className="grid min-w-0 flex-1 gap-0.5">
				<div className="flex flex-wrap items-center gap-2">
					<Heading className="truncate text-body font-semibold text-text">
						{publication.title}
					</Heading>
					{publication.definition.mode === "snapshot" && (
						<Badge size="sm" variant="neutral">
							{t(kernelMessage("client.publications.mode.snapshot"))}
						</Badge>
					)}
					{!active && (
						<Badge size="sm" variant="danger">
							{t(kernelMessage("client.publications.status.revoked"))}
						</Badge>
					)}
				</div>
				{active ? (
					<PublicationStatusLine publicationId={PublicationId.make(publication.id)} />
				) : (
					<span className="text-label text-text-muted">
						{t(kernelMessage("client.publications.status.revoked-detail"))}
					</span>
				)}
			</div>
		</div>
	);
}

function PublicationStatusLine(props: { readonly publicationId: PublicationId }) {
	const t = useT();
	const status = useRyotQuery(publicationStatusQuery, props.publicationId);
	if (status.data === undefined) {
		return (
			<span className="text-label text-text-muted">
				{t(
					status.isError
						? kernelMessage("client.publications.status.unavailable")
						: kernelMessage("client.publications.status.checking"),
				)}
			</span>
		);
	}
	if (status.data.status === "ready") {
		const count = status.data.itemCount;
		if (count === undefined) {
			return null;
		}
		return (
			<span className="text-label text-text-muted">
				{t(kernelMessage("sdk.browser.item-count", { count }))}
			</span>
		);
	}
	return (
		<span className="text-label font-medium text-danger">
			{t(attentionMessages[status.data.reason.code])}
		</span>
	);
}
