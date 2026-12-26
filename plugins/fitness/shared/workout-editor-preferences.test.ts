import { expect, it } from "bun:test";

import { resolveWorkoutRestTime } from "./workout-editor-preferences";

const settings = { dropRestTime: 0, failureRestTime: 0, normalRestTime: 60, warmUpRestTime: 30 };

it("resolves rest from explicit choice, exercise override, global setting, then default", () => {
	expect(
		resolveWorkoutRestTime({
			settings,
			lot: "normal",
			explicitSeconds: "0",
			overrides: { normalRestTime: 90 },
		}),
	).toEqual({ seconds: 0, kind: "resolved" });
	expect(
		resolveWorkoutRestTime({ settings, lot: "normal", overrides: { normalRestTime: 90 } }),
	).toEqual({ seconds: 90, kind: "resolved" });
	expect(
		resolveWorkoutRestTime({ settings, lot: "normal", overrides: { normalRestTime: null } }),
	).toEqual({ seconds: 60, kind: "resolved" });
	expect(resolveWorkoutRestTime({ settings, overrides: {}, lot: "warm_up" })).toEqual({
		seconds: 30,
		kind: "resolved",
	});
	expect(resolveWorkoutRestTime({ settings: {}, overrides: {}, lot: "failure" })).toEqual({
		seconds: 0,
		kind: "resolved",
	});
	expect(
		resolveWorkoutRestTime({ settings, lot: "normal", overrides: {}, explicitSeconds: "1.5" }),
	).toEqual({ kind: "invalid" });
	expect(
		resolveWorkoutRestTime({ settings, lot: "normal", overrides: {}, explicitSeconds: " " }),
	).toEqual({ kind: "invalid" });
});
