import { expect } from "bun:test";

import type { QuestionLibrary } from "@ryot-io/contract/modules/applications/questions";
import type {
	RuleChange,
	RuleDraft,
	RuleLibrary,
	RulePreview,
	RuleRecord,
} from "@ryot-io/contract/modules/applications/rules";
import { ApplicationConflict } from "@ryot-io/contract/modules/applications/schemas";
import { NotificationChannelId } from "@ryot-io/contract/schema/brands";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { RulesScreen } from "./rules-screen";

const edge = { compact: false, intent: "none", owner: "kernel" } as const;
const phone = NotificationChannelId.make("phone");
const evenings = { group: "month", source: "meals" } as const;
const dueInput = "2099-01-02T09:00";
const dueAt = new Date(dueInput).toISOString();
const resumedInput = "2099-02-01T08:30";
const resumedAt = new Date(resumedInput).toISOString();

const questions: QuestionLibrary = {
	grants: [],
	revision: 1,
	saved: [{ id: "q1", name: "Evenings", question: evenings }],
	sources: [{ fields: [], key: "meals", name: "Meals", role: "entry" }],
};

const rule = (overrides: Partial<RuleRecord> = {}): RuleRecord => ({
	dueAt,
	id: "r1",
	target: 4,
	total: null,
	message: "",
	revision: 3,
	kind: "goal",
	outcome: null,
	state: "active",
	channelId: null,
	checkedAt: null,
	recipient: null,
	name: "Cook more",
	question: evenings,
	comparison: "atLeast",
	questionName: "Evenings",
	...overrides,
});

const preview = (overrides: Partial<RulePreview["result"]> = {}): RulePreview => ({
	matches: true,
	fingerprint: "print-1",
	result: {
		total: 5,
		zone: "UTC",
		complete: true,
		nextOffset: null,
		rows: [
			{
				count: 2,
				value: null,
				label: "October",
				evidence: [{ key: "meal/1", favorites: [], title: "Pad thai", date: "2026-10-04" }],
			},
		],
		...overrides,
	},
});

const mount = (
	options: {
		readonly demo?: boolean;
		readonly library?: RuleLibrary;
		readonly questions?: QuestionLibrary;
		readonly preview?: (draft: RuleDraft) => RulePreview;
		readonly change?: (change: RuleChange) => Effect.Effect<void, AuthenticatedApiError>;
	} = {},
) => {
	const previews: RuleDraft[] = [];
	const changes: RuleChange[] = [];
	const loads = { count: 0 };
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<RulesScreen demo={options.demo ?? false} />
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			routes: { "/history": <p>History page</p> },
			layer: makeApplicationsApi({
				questionLibrary: () => Effect.succeed(options.questions ?? questions),
				ruleLibrary: () =>
					Effect.sync(() => {
						loads.count += 1;
						return options.library ?? { rules: [], channels: [] };
					}),
				previewRule: (_scope, request) =>
					Effect.sync(() => {
						previews.push(request.payload);
						return (options.preview ?? (() => preview()))(request.payload);
					}),
				changeRule: (_scope, request) =>
					Effect.gen(function* () {
						changes.push(request.payload);
						yield* options.change?.(request.payload) ?? Effect.void;
						return { id: "r1" };
					}),
			}),
		},
	);
	return Effect.acquireRelease(Effect.succeed({ loads, changes, previews }), () =>
		Effect.promise(view.dispose),
	);
};

const find = <T,>(query: () => Promise<T>) => Effect.promise(query);

const choose = (combobox: RegExp, option: string) => {
	fireEvent.click(screen.getByRole("combobox", { name: combobox }));
	fireEvent.click(screen.getByRole("option", { name: new RegExp(`^${option}`) }));
};

const fillGoal = (dialog: HTMLElement) => {
	fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: " Cook more " } });
	choose(/^Question/, "Evenings");
	fireEvent.change(within(dialog).getByLabelText("Results"), { target: { value: "4" } });
	fireEvent.change(within(dialog).getByLabelText("Check at"), { target: { value: dueInput } });
};

const openDetails = (name: string) =>
	find(() => screen.findByRole("button", { name: `Details for ${name}` })).pipe(
		Effect.flatMap((button) => {
			fireEvent.click(button);
			return find(() => screen.findByRole("dialog", { name }));
		}),
	);

const conflict = new AuthenticatedApiError({
	cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
});

it.live("previews a new goal and turns on exactly what was previewed", () =>
	Effect.gen(function* () {
		const { changes, previews } = yield* mount();
		fireEvent.click(yield* find(() => screen.findByRole("button", { name: "New rule" })));
		const dialog = yield* find(() => screen.findByRole("dialog", { name: "New rule" }));
		fillGoal(dialog);
		expect(within(dialog).queryByRole("button", { name: "Turn on" })).toBeNull();
		fireEvent.click(within(dialog).getByRole("button", { name: "Preview" }));
		yield* find(() => within(dialog).findByText("5 results"));
		expect(within(dialog).getByText("Condition met")).not.toBeNull();
		expect(within(dialog).getByText("Records it as met")).not.toBeNull();
		expect(within(dialog).getByText("Only you")).not.toBeNull();
		expect(
			within(dialog)
				.getByRole("link", { name: /Pad thai/ })
				.getAttribute("href"),
		).toBe("/history?key=meal%2F1");
		fireEvent.click(within(dialog).getByRole("button", { name: "Preview" }));
		yield* find(() => waitFor(() => expect(previews).toHaveLength(2)));
		expect(previews[0]).toEqual(previews[1]);
		expect(previews[0]).toEqual({
			dueAt,
			target: 4,
			message: "",
			kind: "goal",
			channelId: null,
			name: "Cook more",
			question: evenings,
			id: previews[0].id,
			comparison: "atLeast",
			questionName: "Evenings",
		});
		fireEvent.click(yield* find(() => within(dialog).findByRole("button", { name: "Turn on" })));
		yield* find(() => waitFor(() => expect(changes).toHaveLength(1)));
		expect(changes).toEqual([
			{ revision: 0, kind: "enable", draft: previews[1], fingerprint: "print-1" },
		]);
		yield* find(() =>
			waitFor(() => expect(screen.queryByRole("dialog", { name: "New rule" })).toBeNull()),
		);
	}),
);

it.live("drops a preview once the draft changes and refuses incomplete results", () =>
	Effect.gen(function* () {
		const { changes } = yield* mount({ preview: () => preview({ complete: false }) });
		fireEvent.click(yield* find(() => screen.findByRole("button", { name: "New rule" })));
		const dialog = yield* find(() => screen.findByRole("dialog", { name: "New rule" }));
		fillGoal(dialog);
		fireEvent.click(within(dialog).getByRole("button", { name: "Preview" }));
		yield* find(() => within(dialog).findByText(/can't be turned on yet/));
		const turnOn = within(dialog).getByRole("button", { name: "Turn on" });
		expect(turnOn.hasAttribute("disabled")).toBe(true);
		fireEvent.change(within(dialog).getByLabelText("Results"), { target: { value: "5" } });
		expect(within(dialog).queryByRole("button", { name: "Turn on" })).toBeNull();
		expect(within(dialog).queryByText("5 results")).toBeNull();
		expect(changes).toEqual([]);
	}),
);

it.live("asks a reminder for a channel and message before previewing", () =>
	Effect.gen(function* () {
		const { previews } = yield* mount({
			library: { rules: [], channels: [{ id: phone, description: "Phone" }] },
		});
		fireEvent.click(yield* find(() => screen.findByRole("button", { name: "New rule" })));
		const dialog = yield* find(() => screen.findByRole("dialog", { name: "New rule" }));
		fillGoal(dialog);
		fireEvent.click(within(dialog).getByRole("radio", { name: "Reminder" }));
		fireEvent.click(within(dialog).getByRole("button", { name: "Preview" }));
		yield* find(() => within(dialog).findByText(/a channel and a message/));
		expect(previews).toEqual([]);
		choose(/^Send to/, "Phone");
		fireEvent.change(within(dialog).getByLabelText("Message"), {
			target: { value: " Time to cook " },
		});
		fireEvent.click(within(dialog).getByRole("button", { name: "Preview" }));
		yield* find(() => within(dialog).findByText("Sends your message"));
		expect(within(dialog).getAllByText("Phone")).toHaveLength(2);
		expect(previews.map((draft) => [draft.kind, draft.channelId, draft.message])).toEqual([
			["reminder", phone, "Time to cook"],
		]);
	}),
);

it.live("pauses an active rule and keeps deletion for settled ones", () =>
	Effect.gen(function* () {
		const { changes } = yield* mount({
			library: {
				channels: [],
				rules: [
					rule(),
					rule({
						id: "r2",
						total: 6,
						state: "met",
						name: "Done",
						checkedAt: "2099-01-02T09:00:00.000Z",
					}),
				],
			},
		});
		const active = yield* openDetails("Cook more");
		expect(within(active).queryByRole("button", { name: "Delete" })).toBeNull();
		fireEvent.click(within(active).getByRole("button", { name: "Pause" }));
		yield* find(() => waitFor(() => expect(changes).toHaveLength(1)));
		yield* find(() =>
			waitFor(() => expect(screen.queryByRole("dialog", { name: "Cook more" })).toBeNull()),
		);
		const settled = yield* openDetails("Done");
		expect(within(settled).getByText(/6 results/)).not.toBeNull();
		fireEvent.click(within(settled).getByRole("button", { name: "Delete" }));
		const confirm = yield* find(() => screen.findByRole("alertdialog"));
		fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
		yield* find(() => waitFor(() => expect(changes).toHaveLength(2)));
		expect(changes).toEqual([
			{ id: "r1", revision: 3, kind: "pause" },
			{ id: "r2", revision: 3, kind: "remove" },
		]);
	}),
);

it.live("marks uncertain and unknown deliveries reviewed without resending", () =>
	Effect.gen(function* () {
		const { changes } = yield* mount({
			library: {
				channels: [{ id: phone, description: "Phone" }],
				rules: [
					rule({ message: "Cook", kind: "reminder", channelId: phone, state: "uncertain" }),
					rule({
						id: "r2",
						kind: "action",
						name: "Pending",
						state: "queued",
						message: "Cook",
						channelId: phone,
					}),
				],
			},
		});
		expect((yield* find(() => screen.findAllByText("Needs attention"))).length).toBe(1);
		expect(screen.getByText("Sending…")).not.toBeNull();
		const pending = yield* openDetails("Pending");
		expect(within(pending).queryByRole("button", { name: "Mark as reviewed" })).toBeNull();
		expect(within(pending).queryByRole("button", { name: "Delete" })).toBeNull();
		fireEvent.click(within(pending).getByRole("button", { name: "Close" }));
		const uncertain = yield* openDetails("Cook more");
		expect(within(uncertain).getByText(/may already have been sent/)).not.toBeNull();
		expect(within(uncertain).getByText("Phone")).not.toBeNull();
		fireEvent.click(within(uncertain).getByRole("button", { name: "Mark as reviewed" }));
		yield* find(() => waitFor(() => expect(changes).toHaveLength(1)));
		expect(changes).toEqual([{ id: "r1", revision: 3, kind: "reconcile" }]);
	}),
);

it.live("resumes a paused rule with a new time and channel under its own identity", () =>
	Effect.gen(function* () {
		const { changes, previews } = yield* mount({
			library: {
				channels: [{ id: phone, description: "Phone" }],
				rules: [rule({ state: "paused", message: "Cook", kind: "reminder" })],
			},
		});
		expect(yield* find(() => screen.findByText("Paused"))).not.toBeNull();
		const details = yield* openDetails("Cook more");
		fireEvent.click(within(details).getByRole("button", { name: "Resume" }));
		const dialog = yield* find(() => screen.findByRole("dialog", { name: "Resume rule" }));
		expect(within(dialog).queryByLabelText("Name")).toBeNull();
		choose(/^Send to/, "Phone");
		fireEvent.change(within(dialog).getByLabelText("Check at"), {
			target: { value: resumedInput },
		});
		fireEvent.click(within(dialog).getByRole("button", { name: "Preview" }));
		fireEvent.click(yield* find(() => within(dialog).findByRole("button", { name: "Turn on" })));
		yield* find(() => waitFor(() => expect(changes).toHaveLength(1)));
		expect(previews).toEqual([
			{
				id: "r1",
				target: 4,
				message: "Cook",
				kind: "reminder",
				channelId: phone,
				dueAt: resumedAt,
				name: "Cook more",
				question: evenings,
				comparison: "atLeast",
				questionName: "Evenings",
			},
		]);
		expect(changes).toEqual([
			{ revision: 3, kind: "enable", draft: previews[0], fingerprint: "print-1" },
		]);
	}),
);

it.live("offers a reload after a conflicting change", () =>
	Effect.gen(function* () {
		const { loads, changes } = yield* mount({
			change: () => Effect.fail(conflict),
			library: { channels: [], rules: [rule()] },
		});
		const details = yield* openDetails("Cook more");
		fireEvent.click(within(details).getByRole("button", { name: "Pause" }));
		yield* find(() => within(details).findByText(/changed somewhere else/));
		const before = loads.count;
		fireEvent.click(within(details).getByRole("button", { name: "Reload" }));
		yield* find(() => waitFor(() => expect(loads.count).toBeGreaterThan(before)));
		expect(screen.queryByRole("dialog", { name: "Cook more" })).toBeNull();
		expect(changes).toHaveLength(1);
	}),
);

it.live("keeps the demo read-only", () =>
	Effect.gen(function* () {
		yield* mount({ demo: true, library: { channels: [], rules: [rule()] } });
		const newRule = yield* find(() => screen.findByRole("button", { name: "New rule" }));
		expect(newRule.hasAttribute("disabled")).toBe(true);
		const details = yield* openDetails("Cook more");
		expect(within(details).getByRole("button", { name: "Pause" }).hasAttribute("disabled")).toBe(
			true,
		);
	}),
);

it.live("sends people to Questions when nothing is saved", () =>
	Effect.gen(function* () {
		yield* mount({ questions: { ...questions, saved: [] } });
		yield* find(() => screen.findByText(/Save one in Questions first/));
		expect(screen.getByRole("button", { name: "New rule" }).hasAttribute("disabled")).toBe(true);
		expect(screen.getByRole("link", { name: "Questions" }).getAttribute("href")).toBe("/questions");
	}),
);
