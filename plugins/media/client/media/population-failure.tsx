import { type Text, useDisplayText } from "@ryot-io/plugin-client-sdk/react";
import type { DisplayText } from "@ryot-io/plugin-kit/messages";
import { Button, Notice } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import type { ReactNode } from "react";

import { useMediaMessages } from "../messages";
import {
	MediaEnrichmentError,
	type MediaEnrichmentOperation,
	useMediaEnrichment,
} from "./enrichment";

export function MediaImagesFailure(props: { readonly entityId: string }) {
	const text = useMediaMessages();
	return (
		<EnrichmentFailure
			kind="assets"
			entityId={props.entityId}
			label={text("common.action.try-again")}
		>
			{text("gallery.error")}
		</EnrichmentFailure>
	);
}

export function MediaTranslationFailure(props: { readonly entityId: string }) {
	const text = useMediaMessages();
	return (
		<EnrichmentFailure
			kind="translation"
			entityId={props.entityId}
			label={text("common.action.try-again")}
		>
			{text("enrichment.translation-failed")}
		</EnrichmentFailure>
	);
}

export function MediaPopulationFailure(props: {
	readonly entityId: string;
	readonly providerName: null | DisplayText;
}) {
	const text = useMediaMessages();
	const display = useDisplayText();
	return (
		<EnrichmentFailure
			kind="population"
			entityId={props.entityId}
			label={text("common.action.try-again")}
		>
			{props.providerName === null
				? text("enrichment.population-failed")
				: text("enrichment.population-failed-from", { provider: display(props.providerName) })}
		</EnrichmentFailure>
	);
}

function EnrichmentFailure(props: {
	readonly label: Text;
	readonly entityId: string;
	readonly children: ReactNode;
	readonly kind: MediaEnrichmentOperation;
}) {
	const retry = useMediaEnrichment(props.entityId, props.kind, "retry");
	return (
		<Notice
			tone="warning"
			className="items-center"
			icon={<AppIcon name="circle-alert" />}
			action={
				<Button
					size="sm"
					variant="secondary"
					className="shrink-0"
					onClick={retry.submit}
					disabled={retry.isPending}
				>
					<AppIcon name="refresh-cw" />
					{props.label}
				</Button>
			}
		>
			<span className="flex flex-col gap-1">
				{props.children}
				{retry.error ? <MediaEnrichmentError /> : null}
			</span>
		</Notice>
	);
}
