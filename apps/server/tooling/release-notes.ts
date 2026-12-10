import { PublishedRelease } from "@ryot-io/contract/modules/release-notes/schemas";
import { inAppRelease, parseReleases } from "@ryot-io/release-notes/release";
import { Effect, FileSystem, Path, Result, Schema } from "effect";

const releasesRoot = Bun.fileURLToPath(new URL("../../../releases", import.meta.url));

export const writeReleaseNotes = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const versions = (yield* fs.readDirectory(releasesRoot)).filter((name) => name !== "README.md");
	const files = yield* Effect.forEach(versions, (version) =>
		Effect.flatMap(fs.readDirectory(path.join(releasesRoot, version)), (names) =>
			Effect.forEach(names, (name) =>
				Effect.map(fs.readFileString(path.join(releasesRoot, version, name)), (source) => ({
					source,
					path: `releases/${version}/${name}`,
				})),
			),
		),
	);
	const releases = parseReleases(files.flat());
	if (Result.isFailure(releases)) {
		return yield* Effect.die(new Error(releases.failure.join("\n")));
	}
	const published = releases.success
		.map(inAppRelease)
		.filter(({ intro, sections }) => intro.length > 0 || sections.length > 0);
	return yield* fs.writeFileString(
		"release-notes.json",
		yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Array(PublishedRelease)))(published),
	);
});
