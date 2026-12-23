import {
	useEntitySchemaName,
	usePluginIdentity,
	useUserPreferences,
} from "@ryot-io/plugin-client-sdk/react";
import { RatingValue } from "@ryot-io/plugin-ui-sdk";

import {
	type MediaPresentationData,
	mediaPresentationSource,
} from "../../shared/entity-presentations";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { defineMediaPresentationPair } from "./entity-presentation";

function Facts({ data }: { readonly data: MediaPresentationData }) {
	const scale = useUserPreferences().data?.ratingScale;
	const schemaName = useEntitySchemaName();
	const { pluginId } = usePluginIdentity(PLUGIN_PACKAGE_ID);
	return (
		<div className="grid min-w-0 gap-1 text-label text-text-muted">
			<span className="truncate">
				{schemaName({ ownerPluginId: pluginId, entitySchemaSlug: data.schemaSlug })}
			</span>
			{data.primary !== null && <span className="truncate">{data.primary}</span>}
			{data.secondary !== null && <span className="truncate">{data.secondary}</span>}
			{data.rating !== null && scale !== undefined && (
				<RatingValue
					scale={scale}
					rating={data.rating}
					className="truncate font-semibold text-brand-text"
				/>
			)}
		</div>
	);
}

export const { rowPresentation: mediaRowPresentation, cardPresentation: mediaCardPresentation } =
	defineMediaPresentationPair({ Facts, aspect: "square", source: mediaPresentationSource });
