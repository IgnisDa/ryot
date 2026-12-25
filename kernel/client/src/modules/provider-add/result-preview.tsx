import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { artworkFit, EntityArtWell } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import type { ComponentProps } from "react";

import { describeProviderSearchResultItem } from "#/modules/provider-add/result-display";
import { ProviderSearchResultRow } from "#/modules/provider-add/result-row";

const PREVIEW_ART = {
	logo: "size-40",
	square: "size-40",
	portrait: "h-56 w-38",
	wide: "aspect-video w-56",
};

/** What a search source says about one result, to tell it from its namesakes before adding it. */
export function ProviderSearchResultPreview(
	props: Omit<ComponentProps<typeof ProviderSearchResultRow>, "onPreview"> & {
		readonly onBack: () => void;
	},
) {
	const t = useT();
	const formatters = useFormatters();
	const { onBack, ...row } = props;
	const { imageUrl, description } = describeProviderSearchResultItem(props.item, t, formatters);
	return (
		<div className="grid gap-4">
			<Button variant="ghost" onClick={onBack} className="justify-self-start">
				<AppIcon name="chevron-left" />
				{t(kernelMessage("client.provider-add.preview.back"))}
			</Button>
			{imageUrl === undefined ? null : (
				<EntityArtWell
					url={imageUrl}
					state="absent"
					monogram={props.item.title}
					fit={artworkFit(props.artworkShape)}
					className={clsx("rounded-md", PREVIEW_ART[props.artworkShape ?? "portrait"])}
				/>
			)}
			<ProviderSearchResultRow {...row} hideArt />
			<p className="max-w-[62ch] text-body text-text-muted">
				{description ?? t(kernelMessage("client.provider-add.preview.no-description"))}
			</p>
		</div>
	);
}
