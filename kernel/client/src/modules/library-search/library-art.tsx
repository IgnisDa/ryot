import type { AssetLocator, ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { HttpUrl } from "@ryot-io/contract/schema/utils";
import { useAssetUrl } from "@ryot-io/plugin-client-sdk/react";
import { EntityArtWell } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import { Schema } from "effect";

const isHttpUrl = Schema.is(HttpUrl);

const displayableImage = (image: null | AssetLocator) =>
	image === null || (image.type === "remote" && !isHttpUrl(image.url)) ? undefined : image;

export const managedImages = (images: readonly (null | undefined | AssetLocator)[]) =>
	images.flatMap((image): readonly ManagedAssetLocator[] =>
		image === null || image === undefined || image.type === "remote" ? [] : [image],
	);

/** The small cover beside a library title in a list, or its type's icon when it has none. */
export function LibraryArt(props: {
	readonly label: string;
	readonly large?: boolean;
	readonly icon?: string | undefined;
	readonly image: null | AssetLocator;
}) {
	const url = useAssetUrl(displayableImage(props.image));
	return (
		<EntityArtWell
			url={url}
			state="absent"
			icon={props.icon}
			monogram={props.label}
			referrerPolicy="no-referrer"
			className={clsx(
				"shrink-0 rounded-sm text-label",
				props.large === true ? "h-14 w-10" : "h-9 w-6.5",
			)}
		/>
	);
}
