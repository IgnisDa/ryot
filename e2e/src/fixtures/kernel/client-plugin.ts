import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fixturePlugin } from "@ryot-io/fixture-plugin";
import { readPluginArchive } from "@ryot-io/plugin-archive";
import { PLUGIN_SOURCE_MANIFEST_ENTRY } from "@ryot-io/plugin-archive/source";
import { Effect, Schema } from "effect";

import { requirePresent } from "~/support/assertions";

import type { Client } from "./auth";
import type { PluginSourcePackage } from "./compiled-package";
import { findPluginInstallationByPackage } from "./plugins";
import {
	installPrivatePluginPackage,
	settledPrivateInstallation,
	updatePrivatePlugin,
} from "./private-plugin";
import { testPluginPackageId } from "./test-plugin";

const fixturePackageIds = new Map<string, PluginPackageId>();

const FIXTURE_CLIENT_REVISION_MARKERS = { A: "revision-a", B: "revision-b" } as const;

/** Selects the fixture home's root element as rendered by one client revision. */
export const fixtureClientRevisionSelector = (revision: FixtureClientPluginRevision) =>
	`[data-fixture-revision="${FIXTURE_CLIENT_REVISION_MARKERS[revision]}"]`;

const archiveUrl = new URL(
	`../../../../plugins/fixture/dist/${fixturePlugin.metadata.packageId}.zip`,
	import.meta.url,
);
const homeEntry = "client/entries/home.tsx";
const homeRoot = '<div className="flex w-full flex-col items-center gap-4 text-text">';
const pokemonPresentationEntry = "client/pokemon-presentation.tsx";
const manifestVersion = 'version: "1.0.0",';
const decoder = new TextDecoder("utf-8", { fatal: true });

type FixtureClientPluginRevision = keyof typeof FIXTURE_CLIENT_REVISION_MARKERS;
export const fixtureClientPluginPackage = (
	revision: FixtureClientPluginRevision,
	variant = "",
	pluginSlug = "fixture",
	presentationEvaluationSignal = false,
) =>
	Effect.gen(function* () {
		const file = Bun.file(archiveUrl);
		if (!(yield* Effect.promise(() => file.exists()))) {
			return yield* Effect.die(
				new Error(`Build @ryot-io/fixture-plugin before this suite: ${archiveUrl.pathname}`),
			);
		}
		const archive = yield* readPluginArchive(
			yield* Effect.promise(() => file.bytes()),
			WORKSPACE_VERSION,
		);
		const { manifest } = requirePresent(
			archive.cache,
			`Build @ryot-io/fixture-plugin with its cache before this suite: ${archiveUrl.pathname}`,
		);
		let packageId = fixturePackageIds.get(pluginSlug);
		if (!packageId) {
			packageId = testPluginPackageId();
			fixturePackageIds.set(pluginSlug, packageId);
		}
		const sourceText = (path: string) => {
			const bytes = archive.source[path];
			return bytes === undefined ? undefined : decoder.decode(bytes);
		};
		const home = sourceText(homeEntry);
		if (!home?.includes(homeRoot)) {
			throw new Error(`Fixture client source '${homeEntry}' has no revision marker target`);
		}
		const version = revision === "A" ? "1.0.0" : "2.0.0";
		const manifestModule = sourceText(PLUGIN_SOURCE_MANIFEST_ENTRY);
		if (!manifestModule?.includes(manifestVersion)) {
			throw new Error("Fixture manifest has no version to revise");
		}
		const marker = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.String))(
			`${FIXTURE_CLIENT_REVISION_MARKERS[revision]}${variant}`,
		);
		const revisedHome = home.replace(
			homeRoot,
			homeRoot.replace("<div ", `<div data-fixture-revision={${marker}} `),
		);
		const revisionHome =
			revision === "B"
				? revisedHome
						.replace("gap-4 text-text", "gap-4 bg-accent-soft text-text")
						.replace(
							'<img alt="" src={logo} className="plugin-logo" />',
							'<StatusMessage tone="success">Revision B is active.</StatusMessage>\n\t\t\t<img alt="" src={logo} className="plugin-logo" />',
						)
				: revisedHome;
		const presentation = sourceText(pokemonPresentationEntry);
		if (presentationEvaluationSignal && presentation === undefined) {
			throw new Error(`Fixture client source '${pokemonPresentationEntry}' is missing`);
		}
		const encoder = new TextEncoder();
		return {
			manifest: { ...manifest, metadata: { ...manifest.metadata, version, packageId } },
			source: {
				...archive.source,
				[homeEntry]: encoder.encode(revisionHome),
				[PLUGIN_SOURCE_MANIFEST_ENTRY]: encoder.encode(
					manifestModule.replace(manifestVersion, `version: "${version}",`),
				),
				"shared/plugin-identity.ts": encoder.encode(
					`import { PluginPackageId } from "@ryot-io/plugin-kit/schema";\nexport const PLUGIN_PACKAGE_ID = PluginPackageId.make(${yield* Schema.encodeEffect(Schema.fromJsonString(Schema.String))(packageId)});`,
				),
				...(presentationEvaluationSignal && presentation !== undefined
					? {
							[pokemonPresentationEntry]: encoder.encode(
								`${presentation}\ndocument.documentElement.dataset.e2ePokemonPresentationEvaluated = "true";\n`,
							),
						}
					: {}),
			},
		} satisfies PluginSourcePackage;
	});

export const installFixtureClientPlugin = (
	client: Client,
	revision: FixtureClientPluginRevision = "A",
	variant = "",
	presentationEvaluationSignal = false,
) =>
	Effect.gen(function* () {
		const pluginPackage = yield* fixtureClientPluginPackage(
			revision,
			variant,
			"fixture",
			presentationEvaluationSignal,
		);
		const installed = yield* installPrivatePluginPackage({ client, config: {}, pluginPackage });
		return yield* settledPrivateInstallation(client, installed.id);
	});

export const updateFixtureClientPlugin = (
	client: Client,
	revision: FixtureClientPluginRevision,
	variant = "",
) =>
	Effect.gen(function* () {
		const pluginPackage = yield* fixtureClientPluginPackage(revision, variant);
		const current = yield* findPluginInstallationByPackage(client, {
			scope: "user",
			packageId: pluginPackage.manifest.metadata.packageId,
		});
		return yield* updatePrivatePlugin({
			client,
			payload: pluginPackage,
			installationId: current.installationId,
			expectedContentHash: current.contentHash,
		});
	});
