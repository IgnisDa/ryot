import type { AssetLocator, ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { HttpUrl } from "@ryot-io/contract/schema/utils";
import { useAssetUrl } from "@ryot-io/plugin-client-sdk/react";
import { EntityArtWell } from "@ryot-io/plugin-ui-sdk/sync";
import { Schema } from "effect";

const isHttpUrl = Schema.is(HttpUrl);

const displayableImage = (image: null | AssetLocator) =>
	image === null || (image.type === "remote" && !isHttpUrl(image.url)) ? undefined : image;

export const managedImages = (images: readonly (null | undefined | AssetLocator)[]) =>
	images.flatMap((image): readonly ManagedAssetLocator[] =>
		image === null || image === undefined || image.type === "remote" ? [] : [image],
	);

/** The small cover beside a library title in a list. */
export function LibraryArt(props: { readonly label: string; readonly image: null | AssetLocator }) {
	const url = useAssetUrl(displayableImage(props.image));
	return (
		<EntityArtWell
			url={url}
			state="absent"
			monogram={props.label}
			referrerPolicy="no-referrer"
			className="h-9 w-6.5 shrink-0 rounded-sm text-label"
		/>
	);
}
