#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Config, Effect, Layer, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient } from "effect/http";

import { buildPluginMessages } from "./messages";

const loadBuild = Effect.promise(() => import("./build"));
const loadPush = Effect.promise(() => import("./push"));

const buildCommand = Command.make(
	"build",
	{
		watch: Flag.Boolean("watch").pipe(Flag.withDefault(false)),
		cache: Flag.Boolean("cache").pipe(Flag.withDefault(false)),
		skipInitial: Flag.Boolean("skip-initial").pipe(Flag.withDefault(false)),
		output: Flag.String("output").pipe(Flag.withSchema(Schema.NonEmptyString), Flag.optional),
	},
	Effect.fn("buildCommand")(function* ({ watch, cache, output, skipInitial }) {
		const { runPluginBuild } = yield* loadBuild;
		return yield* runPluginBuild({
			watch,
			cache,
			skipInitial,
			cwd: process.cwd(),
			output: Option.getOrUndefined(output),
		});
	}),
).pipe(
	Command.provide(Layer.unwrap(Effect.map(loadBuild, ({ pluginBuildLayer }) => pluginBuildLayer))),
);

const messagesCommand = Command.make(
	"messages",
	{},
	Effect.fn("messagesCommand")(function* () {
		yield* buildPluginMessages(process.cwd());
	}),
);

const pushCommand = Command.make(
	"push",
	{
		check: Flag.Boolean("check").pipe(Flag.withDefault(false)),
		server: Flag.String("server").pipe(
			Flag.withSchema(Schema.NonEmptyString),
			Flag.withFallbackConfig(Config.NonEmptyString("RYOT_SERVER_URL")),
		),
	},
	Effect.fn("pushCommand")(function* ({ check, server }) {
		const { runPluginPush } = yield* loadPush;
		yield* runPluginPush({ check, server, cwd: process.cwd() });
	}),
).pipe(
	Command.provide(
		Layer.merge(
			FetchHttpClient.layer,
			Layer.unwrap(Effect.map(loadBuild, ({ pluginBuildLayer }) => pluginBuildLayer)),
		),
	),
);

const pluginCommand = Command.make("plugin").pipe(
	Command.withSubcommands([buildCommand, messagesCommand, pushCommand]),
);

const cli = Command.make("ryot").pipe(Command.withSubcommands([pluginCommand]));

const program = Command.run(cli, { version: "0.0.0" });

if (import.meta.main) {
	BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)));
}
