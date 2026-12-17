import { Result } from "@ryot-io/plugin-kit/effect";
import type { SelectedRowsSource } from "@ryot-io/plugin-kit/ryotql";

const presentationRowDefaults = {
	image: null,
	id: "media-1",
	name: "Fixture",
	restriction: null,
	publishDate: null,
	publishYear: null,
	progressPercent: 42,
	state: "in_progress",
	productionStatus: null,
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
};

export const decodeFlatPresentation = <Presentation>(
	recipes: { readonly presentationSource: SelectedRowsSource<Presentation> },
	row: Record<string, unknown>,
) => {
	const decoded = Result.getOrThrow(
		recipes.presentationSource.decode({ ...presentationRowDefaults, ...row }),
	);
	return { ...decoded, batchAssets: [] };
};
