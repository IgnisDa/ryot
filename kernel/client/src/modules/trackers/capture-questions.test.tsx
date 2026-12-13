import { expect } from "bun:test";

import type {
	ApplicationDestination,
	CaptureForm,
} from "@ryot-io/contract/modules/applications/schemas";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Fiber, Layer } from "effect";
import { useLayoutEffect } from "react";

import { mountHostedTestScreen } from "#/host-screen.test-support";

import {
	asksCaptureQuestions,
	type CaptureOutcome,
	type CaptureRequest,
	useCaptureQuestions,
} from "./capture-questions";

const request: CaptureRequest = {
	input: { title: "Dune" },
	operationSlug: "log-watch",
	packageId: PluginPackageId.make("test/media"),
};

const form: CaptureForm = {
	revision: 3,
	scope: "entry",
	key: "t:tracker-1",
	title: "Evening check-in",
	fields: [{ id: "mood", options: [], name: "Mood", kind: "text", maximum: null, retired: false }],
	presets: [
		{
			name: "",
			id: "default",
			rules: [{ when: null, hidden: false, initial: null, required: true, fieldId: "mood" }],
		},
	],
};

const destination = (
	packageId: null | string,
	captureOperation?: string,
): ApplicationDestination => ({
	href: "/t",
	search: [],
	icon: "list",
	summary: false,
	slug: "tracker",
	kind: "tracker",
	name: "Watched",
	key: "t:tracker-1",
	installationId: null,
	packageId: packageId === null ? null : PluginPackageId.make(packageId),
	tracker: {
		fields: true,
		actionHref: "/t/new",
		...(captureOperation === undefined ? {} : { captureOperation }),
	},
});

type Ask = (request: CaptureRequest) => Effect.Effect<CaptureOutcome>;

function Harness(props: {
	readonly active: boolean;
	readonly onAsk: (ask: Ask) => void;
	readonly load: (request: CaptureRequest) => Effect.Effect<null | CaptureForm, unknown>;
}) {
	const questions = useCaptureQuestions({
		compact: false,
		load: props.load,
		safeAreaBottom: 0,
		active: props.active,
	});
	useLayoutEffect(() => {
		props.onAsk(questions.ask);
	});
	return questions.dialog;
}

const mountQuestions = (
	load: (request: CaptureRequest) => Effect.Effect<null | CaptureForm, unknown>,
) => {
	const handle: { ask?: Ask } = {};
	const loads: CaptureRequest[] = [];
	const view = mountHostedTestScreen(
		<Harness
			active
			onAsk={(ask) => {
				handle.ask = ask;
			}}
			load={(next) => {
				loads.push(next);
				return Effect.andThen(Effect.yieldNow, load(next));
			}}
		/>,
		{ layer: Layer.empty, query: () => Effect.die("unexpected query") },
	);
	const ask = () =>
		Effect.gen(function* () {
			const ready = yield* Effect.promise(() =>
				waitFor(() => {
					assert(handle.ask);
					return handle.ask;
				}),
			);
			return yield* Effect.forkChild(ready(request));
		});
	return { ...view, ask, loads };
};

const findDialog = (name: string) => Effect.promise(() => screen.findByRole("dialog", { name }));

it("asks only for operations a tracker captures, or when that is not known yet", () => {
	expect(asksCaptureQuestions(undefined, request)).toBe(true);
	expect(asksCaptureQuestions([destination("test/media", "log-watch")], request)).toBe(true);
	expect(
		asksCaptureQuestions(
			[
				destination("test/media"),
				destination(null, "log-watch"),
				destination("test/media", "rate"),
				destination("test/books", "log-watch"),
			],
			request,
		),
	).toBe(false);
});

it.live("lets the operation continue without a dialog when it has no questions", () =>
	Effect.gen(function* () {
		const view = mountQuestions(() => Effect.succeed(null));
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const outcome = yield* Fiber.join(yield* view.ask());
		expect(outcome).toEqual({ kind: "proceed" });
		expect(view.loads).toEqual([request]);
		expect(screen.queryByRole("dialog")).toBeNull();
	}),
);

it.live("returns private answers only once they are valid", () =>
	Effect.gen(function* () {
		const view = mountQuestions(() => Effect.succeed(form));
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const fiber = yield* view.ask();
		const dialog = yield* findDialog("Evening check-in");
		expect(within(dialog).getByText("Only you can see these answers.")).toBeTruthy();
		fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
		yield* Effect.promise(() => within(dialog).findByText("Add an answer."));
		expect(fiber.pollUnsafe()).toBeUndefined();
		fireEvent.change(within(dialog).getByRole("textbox", { name: "Mood" }), {
			target: { value: "Calm" },
		});
		fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
		expect(yield* Fiber.join(fiber)).toEqual({
			kind: "proceed",
			captured: {
				title: form.title,
				fields: form.fields,
				capture: {
					revision: 3,
					scope: "entry",
					key: "t:tracker-1",
					presetId: "default",
					answers: { mood: "Calm" },
				},
			},
		});
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
	}),
);

it.live("returns to the plugin's form without answers when the person goes back", () =>
	Effect.gen(function* () {
		const view = mountQuestions(() => Effect.succeed(form));
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const fiber = yield* view.ask();
		const dialog = yield* findDialog("Evening check-in");
		fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));
		expect(yield* Fiber.join(fiber)).toEqual({ kind: "cancelled" });
	}),
);

it.live("offers another try when the questions could not load", () =>
	Effect.gen(function* () {
		let attempts = 0;
		const view = mountQuestions(() =>
			Effect.suspend(() => {
				attempts += 1;
				return attempts === 1 ? Effect.fail("offline") : Effect.succeed(form);
			}),
		);
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const fiber = yield* view.ask();
		const failed = yield* findDialog("Private questions");
		expect(within(failed).getByText("Couldn't load these questions.")).toBeTruthy();
		expect(fiber.pollUnsafe()).toBeUndefined();
		fireEvent.click(within(failed).getByRole("button", { name: "Try again" }));
		const dialog = yield* findDialog("Evening check-in");
		expect(within(dialog).getByRole("textbox", { name: "Mood" })).toBeTruthy();
		expect(view.loads).toHaveLength(2);
		expect(fiber.pollUnsafe()).toBeUndefined();
	}),
);

it.live("closes the questions when the request is abandoned", () =>
	Effect.gen(function* () {
		const view = mountQuestions(() => Effect.succeed(form));
		yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
		const fiber = yield* view.ask();
		yield* findDialog("Evening check-in");
		yield* Fiber.interrupt(fiber);
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
	}),
);

it.live("cancels open questions when the page goes away", () =>
	Effect.gen(function* () {
		const view = mountQuestions(() => Effect.succeed(form));
		const fiber = yield* view.ask();
		yield* findDialog("Evening check-in");
		yield* Effect.promise(view.dispose);
		expect(yield* Fiber.join(fiber)).toEqual({ kind: "cancelled" });
	}),
);
