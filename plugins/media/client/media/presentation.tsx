import { useUserPreferences } from "@ryot-io/plugin-client-sdk/react";
import { RatingValue } from "@ryot-io/plugin-ui-sdk";

import {
	type MediaPresentationData,
	mediaPresentationSource,
} from "../../shared/entity-presentations";
import { useMediaCopy } from "../messages";
import { defineMediaPresentationPair, mediaEntityFacts } from "./entity-presentation";

function Facts({ data }: { readonly data: MediaPresentationData }) {
	const copy = useMediaCopy();
	const scale = useUserPreferences().data?.ratingScale;
	return (
		<div className="grid min-w-0 gap-1 text-label text-text-muted">
			{mediaEntityFacts(copy, data).map((fact) => (
				<span key={fact} className="truncate">
					{fact}
				</span>
			))}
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
