import { expect } from "bun:test";

import type { AppDirectory, AppProfile } from "@ryot-io/contract/modules/applications/profiles";
import { ApplicationConflict } from "@ryot-io/contract/modules/applications/schemas";
import type {
	TemplateApproval,
	TemplatePlan,
	TemplateReview,
	TrackerTemplate,
} from "@ryot-io/contract/modules/applications/templates";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { TemplateInstall } from "./template-install";

const edge = { compact: false, intent: "none", owner: "kernel" } as const;

const app = (overrides: Partial<AppProfile> & Pick<AppProfile, "id" | "name">): AppProfile => ({
	rule: null,
	revision: 1,
	start: "home",
	readOnly: false,
	theme: "inherit",
	isDefault: false,
	...overrides,
});

const personal = app({ id: "default", isDefault: true, name: "Personal" });
const walks = app({
	id: "walks",
	name: "Walks",
	theme: "dark",
	start: "session",
	templateSource: "evening-walks",
});

const template: TrackerTemplate = {
	dependencies: [],
	source: "evening-walks",
	permissions: { report: true },
	example: "Took the river loop after dinner.",
	design: {
		map: false,
		itemName: "Route",
		entryName: "Walk",
		hintFieldId: "mood",
		name: "Evening walks",
		fields: [
			{
				id: "mood",
				name: "Mood",
				maximum: null,
				kind: "choice",
				retired: false,
				options: [
					{ id: "calm", name: "Calm", retired: false },
					{ id: "tired", name: "Tired", retired: false },
				],
			},
		],
	},
};

const review = (overrides: Partial<TemplateReview> = {}): TemplateReview => ({
	local: [],
	added: [],
	changed: [],
	archived: [],
	conflicts: [],
	newReport: false,
	endsAccess: false,
	fingerprint: "f1",
	design: template.design,
	...overrides,
});

const walksPlan = (report: boolean): TemplatePlan => ({
	pin: false,
	name: "Walks",
	theme: "dark",
	appId: "walks",
	start: "session",
	template: { ...template, example: null, permissions: { report } },
});

const stale = () =>
	new AuthenticatedApiError({
		cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
	});

const mount = (
	options: {
		readonly disabled?: boolean;
		readonly directory?: AppDirectory;
		readonly review?: (plan: TemplatePlan) => TemplateReview;
		readonly apply?: (
			approval: TemplateApproval,
		) => Effect.Effect<{ readonly id: string }, AuthenticatedApiError>;
	} = {},
) => {
	const plans: TemplatePlan[] = [];
	const approvals: TemplateApproval[] = [];
	const installed: string[] = [];
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={edge}>
			<TemplateInstall
				disabled={options.disabled ?? false}
				onInstalled={(id) => installed.push(id)}
				directory={options.directory ?? { apps: [personal] }}
			/>
		</EdgeContext.Provider>,
		{
			query: () => Effect.succeed({ data: {} }),
			layer: makeApplicationsApi({
				previewTemplate: (_scope, { payload }) => {
					plans.push(payload);
					return Effect.succeed((options.review ?? (() => review()))(payload));
				},
				applyTemplate: (_scope, { payload }) => {
					approvals.push(payload);
					return options.apply?.(payload) ?? Effect.succeed({ id: "new-app" });
				},
			}),
		},
	);
	return Effect.acquireRelease(Effect.succeed({ plans, approvals, installed }), () =>
		Effect.promise(view.dispose),
	);
};

const pick = (file: File) =>
	Effect.gen(function* () {
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Import tracker" })),
		);
		const input = document.body.querySelector<HTMLInputElement>("input[type=file]");
		expect(input?.accept).toBe(".json,application/json");
		Object.defineProperty(input, "files", { value: { length: 1, item: () => file } });
		fireEvent.change(input ?? document.body);
	});

const json = (value: unknown) => new File([JSON.stringify(value)], "walks.json");

const openDialog = (file: File = json(template)) =>
	Effect.gen(function* () {
		yield* pick(file);
		return within(
			yield* Effect.promise(() => screen.findByRole("dialog", { name: "Import tracker" })),
		);
	});

it.live("rejects files that are not exactly a tracker design", () =>
	Effect.gen(function* () {
		const { plans } = yield* mount();
		const rejected = [
			new File(["{"], "broken.json"),
			json({ ...template, script: "run()" }),
			json({ ...template, dependencies: ["https://example.com/plugin.js"] }),
			json({ ...template, design: { ...template.design, fields: "Mood" } }),
		];
		for (const file of rejected) {
			yield* pick(file);
			expect(
				yield* Effect.promise(() => screen.findByText("This file isn't a tracker you can import.")),
			).toBeTruthy();
		}
		yield* pick(new File(["x".repeat(1024 * 1024 + 1)], "large.json"));
		expect(
			yield* Effect.promise(() => screen.findByText("This file is too large to import.")),
		).toBeTruthy();
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(plans).toEqual([]);
	}),
);

it.live("installs a new app with the chosen settings without saving the example", () =>
	Effect.gen(function* () {
		const { plans, approvals, installed } = yield* mount({
			review: () => review({ added: ["Mood"] }),
		});
		const dialog = yield* openDialog();
		expect(dialog.queryByRole("radio", { name: "A new app" })).toBeNull();
		const name = dialog.getByRole("textbox", { name: "Name" });
		expect(name).toHaveProperty("value", "Evening walks");
		fireEvent.change(name, { target: { value: " Walks " } });
		fireEvent.click(dialog.getByRole("radio", { name: "Photos" }));
		fireEvent.click(dialog.getByRole("switch", { name: "Pin to Home" }));
		fireEvent.click(dialog.getByRole("button", { name: "Review" }));
		expect(
			yield* Effect.promise(() => dialog.findByRole("heading", { name: "Review import" })),
		).toBeTruthy();
		expect(dialog.getByText("One of Calm or Tired")).toBeTruthy();
		expect(dialog.getByText("Entry name").nextElementSibling?.textContent).toBe("Walk");
		expect(dialog.getByText("Shows previous answer")).toBeTruthy();
		expect(dialog.getByText("Adds Mood")).toBeTruthy();
		expect(dialog.getByText("Took the river loop after dinner.")).toBeTruthy();
		expect(dialog.getByText("Shown only here. It isn't saved.")).toBeTruthy();
		expect(
			dialog.getByText(
				"Only the tracker's design is imported. No code, records or connections come with this file.",
			),
		).toBeTruthy();
		expect(dialog.queryByText(/Undo latest change/)).toBeNull();
		const plan: TemplatePlan = {
			pin: true,
			appId: null,
			name: "Walks",
			start: "photos",
			theme: "inherit",
			template: { ...template, example: null },
		};
		expect(plans).toEqual([plan]);
		fireEvent.click(dialog.getByRole("button", { name: "Import" }));
		yield* Effect.promise(() => waitFor(() => expect(installed).toEqual(["new-app"])));
		expect(approvals).toEqual([{ plan, fingerprint: "f1" }]);
		expect(screen.queryByRole("dialog")).toBeNull();
	}),
);

it.live("updates a matching app only when chosen, keeping local changes and its settings", () =>
	Effect.gen(function* () {
		const { plans, approvals, installed } = yield* mount({
			directory: { apps: [personal, walks, app({ id: "other", name: "Other" })] },
			review: (plan) =>
				review({
					local: ["Mood"],
					endsAccess: true,
					changed: ["Route"],
					added: ["Distance"],
					conflicts: ["Mood"],
					archived: ["Weather"],
					newReport: plan.template.permissions.report,
					fingerprint: plan.template.permissions.report ? "f1" : "f2",
				}),
		});
		const dialog = yield* openDialog();
		expect(dialog.getByRole("radio", { name: "A new app" }).getAttribute("aria-checked")).toBe(
			"true",
		);
		expect(dialog.queryByRole("radio", { name: "Update Other" })).toBeNull();
		fireEvent.click(dialog.getByRole("radio", { name: "Update Walks" }));
		expect(dialog.queryByRole("textbox", { name: "Name" })).toBeNull();
		expect(dialog.queryByRole("switch", { name: "Pin to Home" })).toBeNull();
		fireEvent.click(dialog.getByRole("button", { name: "Review" }));
		expect(
			yield* Effect.promise(() => dialog.findByText("Keeps your changes to Mood")),
		).toBeTruthy();
		expect(dialog.getByText("Adds Distance")).toBeTruthy();
		expect(dialog.getByText("Changes Route")).toBeTruthy();
		expect(dialog.getByText("Archives Weather")).toBeTruthy();
		expect(dialog.getByText("You also changed Mood. Your version is kept.")).toBeTruthy();
		expect(
			dialog.getByText("This ends the design access you gave an agent for this tracker."),
		).toBeTruthy();
		expect(
			dialog.getByText("To reverse this, open Walks and use “Undo latest change” on Home."),
		).toBeTruthy();
		expect(dialog.getByText("Suggests a report")).toBeTruthy();
		fireEvent.click(dialog.getByRole("button", { name: "Decline suggestion" }));
		expect(
			yield* Effect.promise(() =>
				dialog.findByText(
					"Suggestion declined. Nothing is sent or turned on. You can set up a report yourself from Rules in Questions.",
				),
			),
		).toBeTruthy();
		expect(dialog.queryByText("Suggests a report")).toBeNull();
		expect(plans).toEqual([walksPlan(true), walksPlan(false)]);
		fireEvent.click(dialog.getByRole("button", { name: "Update app" }));
		yield* Effect.promise(() => waitFor(() => expect(installed).toEqual(["new-app"])));
		expect(approvals).toEqual([{ fingerprint: "f2", plan: walksPlan(false) }]);
	}),
);

it.live("reviews again after the app changed before applying", () =>
	Effect.gen(function* () {
		let attempts = 0;
		const { plans, approvals, installed } = yield* mount({
			apply: () => {
				attempts += 1;
				return attempts === 1 ? Effect.fail(stale()) : Effect.succeed({ id: "walks-2" });
			},
		});
		const dialog = yield* openDialog();
		fireEvent.click(dialog.getByRole("button", { name: "Review" }));
		fireEvent.click(yield* Effect.promise(() => dialog.findByRole("button", { name: "Import" })));
		expect(
			yield* Effect.promise(() => dialog.findByText("This app changed since you reviewed it.")),
		).toBeTruthy();
		fireEvent.click(dialog.getByRole("button", { name: "Review again" }));
		yield* Effect.promise(() => waitFor(() => expect(plans).toHaveLength(2)));
		yield* Effect.promise(() =>
			waitFor(() =>
				expect(dialog.queryByText("This app changed since you reviewed it.")).toBeNull(),
			),
		);
		fireEvent.click(dialog.getByRole("button", { name: "Import" }));
		yield* Effect.promise(() => waitFor(() => expect(installed).toEqual(["walks-2"])));
		expect(approvals).toHaveLength(2);
	}),
);

it.live("cancels without importing", () =>
	Effect.gen(function* () {
		const { plans, approvals } = yield* mount();
		const dialog = yield* openDialog();
		fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
		yield* Effect.promise(() => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull()));
		expect(plans).toEqual([]);
		expect(approvals).toEqual([]);
	}),
);

it.live("disables importing when asked", () =>
	Effect.gen(function* () {
		yield* mount({ disabled: true });
		const button = yield* Effect.promise(() =>
			screen.findByRole("button", { name: "Import tracker" }),
		);
		expect(button.hasAttribute("disabled")).toBe(true);
	}),
);
