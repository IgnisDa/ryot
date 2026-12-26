import { afterEach, describe, expect } from "bun:test";

import { disposePluginBridges } from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId } from "@ryot-io/plugin-kit/schema";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, within } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act, useEffect, useState } from "react";

import type {
	WorkoutEditorDraft,
	WorkoutEditorOccurrence,
	WorkoutEditorSet,
} from "../../shared/workout-editor-draft";
import { mountDialogInPluginPage } from "../../tests/client/plugin-page";
import { SetSheet } from "./set-sheet";

afterEach(disposePluginBridges);

const makeSet = (included: boolean, clientId = "set-1"): WorkoutEditorSet => ({
	clientId,
	included,
	reps: "8",
	weight: "20",
	setLot: "normal",
	exerciseKind: "reps_and_weight",
	restChoice: { kind: "inherited" },
});

const makeOccurrence = (set: WorkoutEditorSet): WorkoutEditorOccurrence => ({
	notes: [],
	images: [],
	videos: [],
	sets: [set],
	isCollapsed: false,
	clientId: "occurrence-1",
	exerciseKind: "reps_and_weight",
	exerciseId: EntityId.make("exercise-1"),
});

const makeDraft = (occurrence: WorkoutEditorOccurrence): WorkoutEditorDraft => ({
	images: [],
	videos: [],
	supersets: [],
	name: "Workout",
	draftId: "draft-1",
	mode: { kind: "live" },
	displayEnergyUnit: "kcal",
	occurrences: [occurrence],
	activeDurationIntent: "set",
	kind: "fitness-workout-editor",
});

const propsFor = (
	set: WorkoutEditorSet,
	overrides: Partial<Parameters<typeof SetSheet>[0]> = {},
): Parameters<typeof SetSheet>[0] => {
	const occurrence = makeOccurrence(set);
	return {
		set,
		pro: false,
		occurrence,
		disabled: false,
		previous: undefined,
		inheritedRestSeconds: 60,
		onClose: () => undefined,
		onChange: () => undefined,
		onDelete: () => undefined,
		exerciseName: "Bench press",
		draft: makeDraft(occurrence),
		onCopyPrevious: () => undefined,
		...overrides,
	};
};

const click = (element: Element) =>
	act(() => {
		fireEvent.click(element);
	});

type SheetProps = Parameters<typeof SetSheet>[0];

const mountSheet = (initial: SheetProps) => {
	let update: undefined | ((props: SheetProps) => void);
	function Probe() {
		const [props, setProps] = useState(initial);
		useEffect(() => {
			update = setProps;
		}, []);
		return <SetSheet {...props} />;
	}
	return Effect.map(
		mountDialogInPluginPage(() => <Probe />),
		() => (props: SheetProps) => act(() => update?.(props)),
	);
};

describe("SetSheet", () => {
	it.live(
		"confirms only for the current completed set while enabled and uses the latest callback",
		() =>
			Effect.gen(function* () {
				const deleted: string[] = [];
				const render = yield* mountSheet(
					propsFor(makeSet(true), { onDelete: () => deleted.push("stale") }),
				);
				click(screen.getByRole("button", { name: "Remove set" }));

				const confirmation = screen.getByRole("alertdialog", { name: "Remove completed set?" });
				const confirm = within(confirmation).getByRole("button", { name: "Remove set" });

				render(propsFor(makeSet(false), { onDelete: () => deleted.push("not-included") }));
				expect(confirm.hasAttribute("disabled")).toBe(true);
				click(confirm);
				expect(deleted).toEqual([]);

				render(
					propsFor(makeSet(true, "replacement-set"), {
						onDelete: () => deleted.push("replacement"),
					}),
				);
				expect(confirm.hasAttribute("disabled")).toBe(true);

				render(
					propsFor(makeSet(true), { disabled: true, onDelete: () => deleted.push("disabled") }),
				);
				expect(confirm.hasAttribute("disabled")).toBe(true);
				click(confirm);
				expect(deleted).toEqual([]);

				render(propsFor(makeSet(true), { onDelete: () => deleted.push("current") }));
				expect(confirm.hasAttribute("disabled")).toBe(false);
				click(confirm);

				expect(deleted).toEqual(["current"]);
			}),
		testTimeout,
	);
});
