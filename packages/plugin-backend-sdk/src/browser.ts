import {
	BrowserDelivery,
	BrowserRecognition,
	BrowserRecognitionInput,
} from "@ryot-io/contract/modules/browser-sources/schemas";
import { readArtifact } from "@ryot-io/plugin-backend-sdk/filesystem";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import type { SandboxManifest } from "./core/script-manifest";
import {
	type DefinitionIdentity,
	type GenericScriptDefinition,
	SANDBOX_SCRIPT_DEFINITION,
} from "./driver";

export {
	BrowserPage,
	BrowserDelivery,
	BrowserObservation,
	BrowserRecognition,
	BrowserRecognitionInput,
} from "@ryot-io/contract/modules/browser-sources/schemas";

type PageRecognitionManifest = Extract<SandboxManifest, { readonly kind: "page-recognition" }>;

type PageRecognitionDefinition<Failure> = GenericScriptDefinition<
	PageRecognitionManifest,
	typeof BrowserRecognitionInput,
	typeof BrowserRecognition,
	Failure
>;

/**
 * Says what a page shows, for a browser integration provider that names its slug as `recognize`.
 * Its run gets the page facts the provider declared and returns `null` for a page it does not know,
 * or the label a person sees and the subject the page's observations carry. It only reads.
 */
export const definePageRecognition = <
	Failure,
	Run extends PageRecognitionDefinition<Failure>["run"],
>(
	definition: DefinitionIdentity & { readonly run: Run },
): DefinitionIdentity & { readonly run: Run } & Omit<
		PageRecognitionDefinition<Effect.Error<ReturnType<Run>>>,
		"run"
	> => ({
	...definition,
	output: BrowserRecognition,
	input: BrowserRecognitionInput,
	definitionType: SANDBOX_SCRIPT_DEFINITION,
	manifest: { slug: definition.slug, name: definition.name, kind: "page-recognition" },
});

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
