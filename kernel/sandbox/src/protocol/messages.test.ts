import { expect } from "bun:test";

import { BunFileSystem } from "@effect/platform-bun";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem, Schema } from "effect";

import { sidecarInboundFrames, sidecarOutboundFrames } from "./frame-codec.test-support";
import type { SidecarProtocolError } from "./messages";

const fixtureDirectory = new URL("../../protocol-fixtures/", import.meta.url).pathname;

const decodeIndex = Schema.decodeUnknownEffect(
	Schema.fromJsonString(
		Schema.Array(
			Schema.Struct({
				name: Schema.String,
				direction: Schema.Literals(["inbound", "outbound"]),
				expect: Schema.Literals(["valid", "payload", "framing"]),
			}),
		),
	),
);

const roundTrip = <Frame>(
	codec: {
		readonly encode: (frame: Frame) => Effect.Effect<Uint8Array>;
		readonly decode: (bytes: Uint8Array) => Effect.Effect<Frame, SidecarProtocolError>;
	},
	bytes: Uint8Array,
) => codec.decode(bytes).pipe(Effect.flatMap(codec.encode));

layer(BunFileSystem.layer)((test) => {
	test.effect(
		"decodes every fixture as indexed and re-encodes valid ones unchanged",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const fixtures = yield* decodeIndex(
					yield* fs.readFileString(`${fixtureDirectory}index.json`),
				);
				const files = yield* fs.readDirectory(fixtureDirectory);
				expect(
					files.filter((file) => file !== "index.json" && file !== "limits.json").sort(),
				).toEqual(fixtures.map(({ name }) => `${name}.frame`).sort());
				for (const fixture of fixtures) {
					const bytes = new Uint8Array(
						yield* fs.readFile(`${fixtureDirectory}${fixture.name}.frame`),
					);
					const result = yield* Effect.result(
						fixture.direction === "inbound"
							? roundTrip(sidecarInboundFrames, bytes)
							: roundTrip(sidecarOutboundFrames, bytes),
					);
					if (fixture.expect === "valid") {
						expect(result._tag === "Success" && result.success, fixture.name).toEqual(bytes);
					} else {
						expect(result._tag === "Failure" && result.failure.reason, fixture.name).toBe(
							fixture.expect,
						);
					}
				}
			}),
		testTimeout,
	);
});
