import { expect } from "bun:test";

import type { FormPreset } from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { PresetFields, type PresetFieldsValue } from "./preset-fields";

const fields: readonly TrackerField[] = [
	{ options: [], id: "weight", maximum: null, retired: false, name: "Weight", kind: "number" },
	{ id: "note", options: [], name: "Note", kind: "text", maximum: null, retired: false },
];

const presets: readonly FormPreset[] = [
	{
		id: "default",
		name: "Usual",
		rules: [
			{ when: null, hidden: false, initial: null, required: true, fieldId: "weight" },
			{ when: null, hidden: true, initial: null, required: false, fieldId: "note" },
		],
	},
	{ rules: [], id: "morning", name: "Morning" },
];

const mountFields = (props: Omit<Parameters<typeof PresetFields>[0], "onChange">) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const changes: PresetFieldsValue[] = [];
			const view = mountHostedTestScreen(
				<PresetFields {...props} onChange={(value) => changes.push(value)} />,
				{ layer: makeApplicationsApi(), query: () => Effect.succeed({ data: {} }) },
			);
			return { ...view, changes };
		}),
		(view) => Effect.promise(view.dispose),
	);

it.live(
	"reports answers once per change and leaves skipped answers out",
	() =>
		Effect.gen(function* () {
			const view = yield* mountFields({
				fields,
				presets,
				initialAnswers: { weight: 72, note: "Resumed" },
			});
			yield* Effect.promise(() =>
				waitFor(() =>
					expect(view.changes).toEqual([
						{ valid: true, presetId: "default", answers: { weight: 72 } },
					]),
				),
			);
			expect(screen.queryByRole("textbox", { name: "Note" })).toBeNull();
			fireEvent.change(screen.getByRole("textbox", { name: "Weight" }), { target: { value: "" } });
			yield* Effect.promise(() =>
				waitFor(() =>
					expect(view.changes.at(-1)).toEqual({ answers: {}, valid: false, presetId: "default" }),
				),
			);
			fireEvent.click(screen.getByRole("radio", { name: "All questions" }));
			yield* Effect.promise(() =>
				waitFor(() =>
					expect(view.changes.at(-1)).toEqual({ valid: true, answers: { note: "Resumed" } }),
				),
			);
			expect(view.changes).toHaveLength(3);
		}),
	testTimeout,
);

it.live(
	"starts from a named shortcut",
	() =>
		Effect.gen(function* () {
			const view = yield* mountFields({ fields, presets, initialPresetId: "morning" });
			yield* Effect.promise(() =>
				waitFor(() =>
					expect(view.changes).toEqual([{ answers: {}, valid: true, presetId: "morning" }]),
				),
			);
			expect(screen.getByRole("radio", { name: "Morning" }).getAttribute("aria-checked")).toBe(
				"true",
			);
			expect(screen.getByRole("textbox", { name: "Note" })).toBeTruthy();
		}),
	testTimeout,
);
