import type { ProviderDetailsResult } from "@ryot-app/plugin-backend-sdk/provider";
import { Effect, FileSystem, Path } from "effect";

import { manifestText } from "~/fixtures/kernel/manifest-text";
import type { shippedPluginTestProviders } from "~/fixtures/kernel/sandbox-provider";
import { sourceLiteral } from "~/support/source-literal";

const artworkSources = [
	"shared/media-image.ts",
	"backend/lib/failures.ts",
	"backend/lib/error-message.ts",
	"backend/lib/provider-artwork.ts",
];

const providerSource = (
	input: { slug: string; entitySchema: string },
	details: ProviderDetailsResult,
) => `
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { defineProvider, providerOperationContracts } from "@ryot-app/plugin-backend-sdk/provider";

import { withProviderArtwork } from "../../lib/provider-artwork";

const details = Schema.decodeSync(providerOperationContracts.details.output)(${sourceLiteral(details)});

export default defineProvider({
  slug: ${sourceLiteral(input.slug)},
  name: { key: "e2e.provider" },
  information: { source: "e2e" },
  entitySchema: ${sourceLiteral(input.entitySchema)},
  operations: { details: withProviderArtwork(() => Effect.succeed(details)) },
});
`;

/** A stand-in provider whose details pass through Media's provider artwork wrapper, as real providers do. */
export const attachMediaArtworkProvider = (
	providers: Effect.Success<ReturnType<typeof shippedPluginTestProviders>>,
	input: { slug: string; rootEntitySchemaSlug: string; details: ProviderDetailsResult },
) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		const fs = yield* FileSystem.FileSystem;
		const mediaRoot = yield* path.fromFileUrl(
			new URL("../../../../../plugins/media/", import.meta.url),
		);
		const files = Object.fromEntries(
			yield* Effect.forEach(artworkSources, (source) =>
				fs
					.readFileString(path.join(mediaRoot, source))
					.pipe(Effect.map((contents) => [source, contents] as const)),
			),
		);
		const entry = `backend/providers/${input.slug}/provider.sandbox.ts`;
		const declaration = (details: ProviderDetailsResult) => ({
			files: {
				...files,
				[entry]: providerSource(
					{ slug: input.slug, entitySchema: input.rootEntitySchemaSlug },
					details,
				),
			},
			provider: {
				slug: input.slug,
				information: { source: "e2e" },
				name: manifestText("E2E Provider Script"),
				rootEntitySchemaSlug: input.rootEntitySchemaSlug,
			},
			scripts: [
				{
					entry,
					capabilities: [],
					name: input.slug,
					slug: input.slug,
					kind: "provider" as const,
					requiredPluginConfigKeys: [],
					providerOperations: ["details" as const],
				},
			],
		});
		const { provider } = yield* providers.attachDeclarations({
			provider: declaration(input.details),
		});
		return {
			...provider,
			update: (details: ProviderDetailsResult) =>
				providers.attachDeclarations({ provider: declaration(details) }).pipe(Effect.asVoid),
		};
	});
