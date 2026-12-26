import { BunRuntime, BunServices } from "@effect/platform-bun";
import { brand } from "@ryot-io/brand";
import { encodeUnknownJson } from "@ryot-io/ts-utils/json";
import { Effect, FileSystem, Path } from "effect";
import { ChildProcess } from "effect/process";
import sharp from "sharp";

const DEBUG = "#4dabf7";
const ICON = "AppIcon-512@2x.png";

const program = Effect.gen(function* () {
	const path = yield* Path.Path;
	const fs = yield* FileSystem.FileSystem;
	const client = yield* path.fromFileUrl(new URL("..", import.meta.url));
	const web = path.join(client, "public");
	const source = path.join(client, "assets/icon-only.png");
	const resources = path.join(client, "android/app/src/main/res");
	const catalog = path.join(client, "ios/App/App/Assets.xcassets");
	const activityLogo = path.join(
		client,
		"ios/App/RyotLiveActivities/Assets.xcassets/RyotLogo.imageset",
	);
	const bin = path.join(client, "node_modules/.bin/capacitor-assets");
	const generate = Effect.fn("generateNativeAssets")(function* (
		background: string,
		...args: string[]
	) {
		const child = yield* ChildProcess.make(
			bin,
			[
				"generate",
				...args,
				"--iconBackgroundColor",
				background,
				"--iconBackgroundColorDark",
				background,
				"--splashBackgroundColor",
				brand.ember,
				"--splashBackgroundColorDark",
				brand.ember,
			],
			{ cwd: client, stdout: "inherit", stderr: "inherit" },
		);
		const exitCode = yield* child.exitCode;
		if (Number(exitCode) !== 0) {
			return yield* Effect.die(new Error(`capacitor-assets exited with ${Number(exitCode)}`));
		}
		return undefined;
	});

	yield* fs.makeDirectory(activityLogo, { recursive: true });
	yield* Effect.forEach([1, 2, 3], (scale) =>
		Effect.promise(() =>
			sharp(path.join(client, "assets/logo.png"))
				.trim()
				.resize(24 * scale, 24 * scale, { fit: "contain", background: "#00000000" })
				.png()
				.toFile(path.join(activityLogo, `ryot-logo@${scale}x.png`)),
		),
	);
	yield* fs.writeFileString(
		path.join(activityLogo, "Contents.json"),
		yield* encodeUnknownJson({
			info: { version: 1, author: "xcode" },
			properties: { "template-rendering-intent": "template" },
			images: [1, 2, 3].map((scale) => ({
				idiom: "universal",
				scale: `${scale}x`,
				filename: `ryot-logo@${scale}x.png`,
			})),
		}),
	);

	// `icon-only.png` bakes the brand orange into its pixels, so no background colour can move the iOS
	// icon off brand. The debug icon comes from `assets/dev`, where the transparent mark is the only
	// source and the colour does apply.
	yield* generate(DEBUG, "--ios", "--assetPath", "assets/dev");
	const debugIcon = path.join(catalog, "AppIconDev.appiconset");
	yield* fs.makeDirectory(debugIcon, { recursive: true });
	yield* fs.rename(path.join(catalog, "AppIcon.appiconset", ICON), path.join(debugIcon, ICON));
	yield* fs.writeFileString(
		path.join(debugIcon, "Contents.json"),
		yield* encodeUnknownJson({
			info: { version: 1, author: "xcode" },
			images: [{ filename: ICON, platform: "ios", size: "1024x1024", idiom: "universal" }],
		}),
	);

	// `capacitor-assets` scales the iOS splash logo relative to the source image but the Android one
	// relative to the target canvas, so each platform needs its own size for the mark.
	yield* generate(brand.ember, "--ios", "--logoSplashTargetWidth", "512");
	yield* generate(brand.ember, "--android", "--logoSplashScale", "0.4");

	// `capacitor-assets` insets both adaptive-icon layers into the 72dp safe zone and emits a solid
	// colour background bitmap per density. An adaptive background must be full-bleed, or launcher
	// parallax reveals transparent edges, so the layers are rewritten to reference the brand colour.
	yield* Effect.forEach(
		["ic_launcher.xml", "ic_launcher_round.xml"],
		(name) =>
			fs.writeFileString(
				path.join(resources, "mipmap-anydpi-v26", name),
				`<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
`,
			),
		{ discard: true, concurrency: "unbounded" },
	);
	const directories = yield* fs.readDirectory(resources);
	yield* Effect.forEach(
		directories.filter((directory) => directory.startsWith("mipmap-")),
		(directory) =>
			fs.remove(path.join(resources, directory, "ic_launcher_background.png"), { force: true }),
		{ discard: true, concurrency: "unbounded" },
	);

	// Android draws a notification icon from its alpha alone: the mark in white, 22dp inside 24dp.
	yield* Effect.forEach(
		Object.entries({ mdpi: 1, xhdpi: 2, hdpi: 1.5, xxhdpi: 3, xxxhdpi: 4 }),
		([density, scale]) => {
			const directory = path.join(resources, `drawable-${density}`);
			return Effect.andThen(
				fs.makeDirectory(directory, { recursive: true }),
				Effect.promise(() =>
					sharp(path.join(client, "assets/logo.png"))
						.trim()
						.resize(22 * scale, 22 * scale, { fit: "contain", background: "#00000000" })
						.extend({
							top: Math.floor(scale),
							left: Math.floor(scale),
							right: Math.ceil(scale),
							background: "#00000000",
							bottom: Math.ceil(scale),
						})
						.linear([0, 0, 0, 1], [255, 255, 255, 0])
						.png()
						.toFile(path.join(directory, "ic_stat_ryot.png")),
				),
			);
		},
		{ discard: true, concurrency: "unbounded" },
	);

	// `index.html` and the web app manifest link these directly. `capacitor-assets` only writes into the native projects,
	// and its `--pwa` mode emits a whole Apple splash set under names of its own.
	yield* Effect.promise(() => sharp(source).resize(64).png().toFile(path.join(web, "favicon.png")));
	yield* Effect.promise(() =>
		sharp(source).resize(180).png().toFile(path.join(web, "apple-touch-icon.png")),
	);
	yield* Effect.forEach([192, 512], (size) =>
		Effect.promise(() =>
			sharp(source)
				.resize(size)
				.png()
				.toFile(path.join(web, `icon-${size}.png`)),
		),
	);
});

BunRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(BunServices.layer)));
