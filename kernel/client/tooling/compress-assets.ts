import { parseArgs } from "node:util";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, FileSystem, Path } from "effect";

const {
	positionals: [directory = "dist/assets"],
} = parseArgs({ allowPositionals: true });

/** Writes the compressed copies the server sends, at levels too slow to run for every request. */
const compress = Effect.fn("compressAsset")(function* (file: string) {
	const fs = yield* FileSystem.FileSystem;
	const source = yield* fs.readFile(file);
	yield* fs.writeFile(
		`${file}.br`,
		brotliCompressSync(source, {
			params: { [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY },
		}),
	);
	yield* fs.writeFile(`${file}.gz`, gzipSync(source, { level: constants.Z_BEST_COMPRESSION }));
});

BunRuntime.runMain(
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem;
		const path = yield* Path.Path;
		const names = yield* fs.readDirectory(directory);
		const files = names.filter((name) => /\.(css|js|svg|wasm)$/.test(name));
		yield* Effect.forEach(files, (name) => compress(path.join(directory, name)), { discard: true });
		yield* Effect.logInfo(`Compressed ${files.length} client files`);
	}).pipe(Effect.provide(BunServices.layer)),
);
