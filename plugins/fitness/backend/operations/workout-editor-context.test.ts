import { expect, it } from "bun:test";

import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineSandboxTestHost } from "@ryot-app/plugin-backend-sdk/testing";

import definition from "./workout-editor-context.sandbox";

const { manifest } = definition;

it("returns trusted availability and own resolved settings without writing them", () => {
	const settings = {
		muteSounds: true,
		energyUnit: "kJ",
		dropRestTime: 20,
		normalRestTime: 0,
		warmUpRestTime: 10,
		failureRestTime: 30,
		unitSystem: "imperial",
		promptForRestTimer: false,
		startTimerForDurationExercises: true,
	};
	return Effect.runPromise(
		Effect.gen(function* () {
			const result = yield* definition.run(
				{},
				defineSandboxTestHost(manifest, { getUserSettings: () => Effect.succeed(settings) }),
			);
			expect(result).toEqual<unknown>({ output: { settings } });
		}),
	);
});
