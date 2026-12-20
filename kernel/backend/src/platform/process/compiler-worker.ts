import { packagedWorkerDirectory } from "@ryot-io/plugin-build/worker/paths";
import { Effect, Path } from "effect";

export const compilerWorkerPath = (specifier: string, packagedFile: string) =>
	Effect.gen(function* () {
		const path = yield* Path.Path;
		return packagedWorkerDirectory
			? path.resolve(packagedWorkerDirectory, packagedFile)
			: Bun.resolveSync(specifier, import.meta.dir);
	});
