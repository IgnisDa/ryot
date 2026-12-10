import { Effect } from "effect";

import { ManagedAssetReferencesRepository } from "./managed-asset-references-repository";

export const referencedAssetLocators = (
	...input: Parameters<ManagedAssetReferencesRepository["Service"]["referencedLocators"]>
) =>
	Effect.flatMap(ManagedAssetReferencesRepository.make, (references) =>
		references.referencedLocators(...input),
	);
