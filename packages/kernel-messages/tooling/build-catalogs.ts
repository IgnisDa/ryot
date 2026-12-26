#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { compileCatalogs, writeCatalogModules } from "@ryot-io/i18n/compiler/build";
import { generateCatalogModules } from "@ryot-io/i18n/compiler/codegen";
import { Effect, Path } from "effect";

const program = Effect.gen(function* () {
	const path = yield* Path.Path;
	const packageRoot = path.resolve(
		path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
		"..",
	);
	const outputRoot = path.join(packageRoot, "dist");
	const built = yield* compileCatalogs({ root: packageRoot, directory: "messages" });

	const modules = generateCatalogModules({
		catalogs: built.catalogs,
		typeName: "KernelCatalog",
		arguments: built.arguments,
		localesName: "kernelLocales",
		localeTypeName: "KernelLocale",
		loaderName: "loadKernelCatalog",
		descriptions: built.descriptions,
		localeModule: (locale) => `@ryot-io/kernel-messages/locales/${locale}`,
	});
	yield* writeCatalogModules({ modules, outputRoot });
	return yield* Effect.logInfo(`Generated kernel catalogs for ${modules.locales.length} locales`);
});

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)));
