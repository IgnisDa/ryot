import { clientArtifactFile, clientRuntimeArtifactMetadata } from "@ryot-io/plugin-client-contract";
import { Layer } from "effect";

import { ImageClientArtifacts } from "#modules/pages/bundles/image-artifacts";
import { ClientArtifactStore } from "#modules/pages/bundles/store";

import { ClientPageCompositionService } from "./composition-service";
import { PagesRepository } from "./repository";
import { PagesService } from "./service";

const runtimeFiles = [
	clientArtifactFile({
		path: "bootstrap.js",
		bytes: new Uint8Array(),
		contentType: "text/javascript; charset=utf-8",
	}),
];
const runtime = { ...clientRuntimeArtifactMetadata("runtime", runtimeFiles), files: runtimeFiles };

/** Page preparation over the database, with an image that ships only an empty runtime. */
export const runtimeImagePagesLayer = PagesService.layer.pipe(
	Layer.provideMerge(
		ClientPageCompositionService.layer.pipe(Layer.provideMerge(ClientArtifactStore.layer)),
	),
	Layer.provideMerge(
		Layer.mergeAll(
			PagesRepository.layer,
			Layer.succeed(
				ImageClientArtifacts,
				ImageClientArtifacts.of({
					renderers: new Map(),
					publicArtifactHashes: new Set([runtime.hash]),
					imageArtifactsByHash: new Map([[runtime.hash, runtime]]),
					runtime: { artifact: runtime, entries: { bootstrap: "bootstrap.js" } },
				}),
			),
		),
	),
);
