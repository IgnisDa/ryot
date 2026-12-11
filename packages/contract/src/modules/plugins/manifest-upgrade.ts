import { Option, Result, Schema } from "effect";

import { type VersionCompatibility, versionCompatibility } from "../system/version";
import { PluginManifest } from "./manifest";
import { convertibleQueryRows } from "./query-rows";

const RecordedManifest = PluginManifest.pipe(Schema.check(convertibleQueryRows));

const RecordedRelease = Schema.Struct({ ryotRelease: Schema.String });

const recordedRelease = (input: unknown) =>
	Option.map(Schema.decodeUnknownOption(RecordedRelease)(input), ({ ryotRelease }) => ryotRelease);

/**
 * Whether Ryot `running` reads a manifest kept outside its database (in an archive, a plugin
 * revision or a backup), by the release it records. A manifest that records none needs a rebuild.
 */
export const pluginManifestCompatibility = (
	input: unknown,
	running: string,
): VersionCompatibility =>
	Option.match(recordedRelease(input), {
		onNone: () => ({ code: "rebuild-required" }),
		onSome: (release) => versionCompatibility(release, running),
	});

// Every release writes the current manifest shape, so a recorded manifest needs no changes yet.
const upgradeFrom = (_release: string, manifest: unknown) => manifest;

/**
 * The one decode of a manifest kept outside the database: it brings the manifest from the release it
 * records to the current shape, then validates it.
 */
export const upgradePluginManifest = (input: unknown) =>
	Option.match(recordedRelease(input), {
		onNone: () => Result.fail("The manifest does not record the Ryot release that built it"),
		onSome: (release) =>
			Result.mapError(
				Schema.decodeUnknownResult(RecordedManifest)(upgradeFrom(release, input)),
				String,
			),
	});
