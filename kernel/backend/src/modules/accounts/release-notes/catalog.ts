import { PublishedRelease } from "@ryot-io/contract/modules/release-notes/schemas";
import { Context, Effect, FileSystem, Layer, Schema } from "effect";

export class ReleaseNotesCatalog extends Context.Service<
	ReleaseNotesCatalog,
	ReadonlyArray<PublishedRelease>
>()("@ryot-io/kernel-backend/modules/accounts/release-notes/catalog/ReleaseNotesCatalog") {
	static readonly layer = Layer.effect(
		this,
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = `${process.cwd()}/release-notes.json`;
			if (!(yield* fs.exists(path))) {
				return [];
			}
			return yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Array(PublishedRelease)))(
				yield* fs.readFileString(path),
			);
		}).pipe(Effect.orDie),
	);
}
