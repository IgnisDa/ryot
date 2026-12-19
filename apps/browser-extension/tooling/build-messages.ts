#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import {
	checkCatalogReferences,
	compileCatalogs,
	writeCatalogModules,
} from "@ryot-io/i18n/compiler/build";
import { generateCatalogModules } from "@ryot-io/i18n/compiler/codegen";
import { isReferenceSource } from "@ryot-io/i18n/compiler/references";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import { Effect, FileSystem, Path } from "effect";

const program = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const packageRoot = path.resolve(
		path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
		"..",
	);
	const built = yield* compileCatalogs({ root: packageRoot, directory: "messages" });
	const sourceRoot = path.join(packageRoot, "src");
	const sources = (yield* fs.readDirectory(sourceRoot, { recursive: true }))
		.filter(isReferenceSource)
		.sort();
	yield* checkCatalogReferences({
		builders: ["extensionMessage"],
		keys: Object.keys(built.source),
		catalogPath: `messages/${SOURCE_LOCALE}.json`,
		references: yield* Effect.forEach(sources, (file) =>
			Effect.map(fs.readFileString(path.join(sourceRoot, file)), (content) => ({
				content,
				path: path.join("src", file),
			})),
		),
	});

	const modules = generateCatalogModules({
		catalogs: built.catalogs,
		arguments: built.arguments,
		typeName: "ExtensionCatalog",
		localesName: "extensionLocales",
		descriptions: built.descriptions,
		localeTypeName: "ExtensionLocale",
		loaderName: "loadExtensionCatalog",
		localeModule: (locale) => `./locales/${locale}.mjs`,
	});
	yield* writeCatalogModules({ modules, outputRoot: path.join(packageRoot, "dist", "messages") });
});

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)));
