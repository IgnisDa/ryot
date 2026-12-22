import { BrowserDelivery } from "@ryot-io/contract/modules/browser-sources/schemas";
import { readArtifact } from "@ryot-io/plugin-backend-sdk/filesystem";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

export {
	BrowserPage,
	BrowserDelivery,
	BrowserObservation,
	BrowserRecognition,
	BrowserRecognitionInput,
} from "@ryot-io/contract/modules/browser-sources/schemas";

const decodeAdmittedDelivery = Schema.decodeEffect(
	Schema.fromJsonString(
		Schema.Struct({
			integrationContext: Schema.Struct({ rawBody: Schema.fromJsonString(BrowserDelivery) }),
		}),
	),
);

/**
 * The delivery a browser integration's run received. The script needs the workflow input's
 * `sourcePayloadHandle` as its `artifactHandle`.
 */
export const readBrowserDelivery = readArtifact.pipe(
	Effect.flatMap((bytes) => decodeAdmittedDelivery(new TextDecoder().decode(bytes))),
	Effect.map(({ integrationContext }) => integrationContext.rawBody),
);
