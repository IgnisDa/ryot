import { expect } from "bun:test";

import type {
	QuestionEdit,
	QuestionLibrary,
	QuestionResult,
} from "@ryot-io/contract/modules/applications/questions";
import { ApplicationConflict } from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { ApiKeyId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { QuestionAccess } from "./access";

const homeKey = ApiKeyId.make("key-home");

const field = (id: string, name: string, kind: TrackerField["kind"]): TrackerField => ({
	id,
	kind,
	name,
	options: [],
	maximum: null,
	retired: false,
});

const library = (grants: QuestionLibrary["grants"] = []): QuestionLibrary => ({
	grants,
	saved: [],
	revision: 7,
	sources: [
		{
			key: "meals",
			name: "Meals",
			role: "entry",
			fields: [
				field("cuisine", "Cuisine", "choice"),
				field("cost", "Cost", "number"),
				field("snaps", "Snaps", "photos"),
				{ ...field("gone", "Gone", "text"), retired: true },
			],
		},
	],
});

const record = (key: string, title: string) => ({
	count: 1,
	value: null,
	label: title,
	evidence: [{ key, title, favorites: [], date: "2026-03-04T12:00:00.000Z" }],
});

const pages: Readonly<Record<number, QuestionResult>> = {
	2: {
		total: 3,
		zone: "UTC",
		complete: true,
		nextOffset: null,
		rows: [record("entry-c", "Tacos")],
	},
	0: {
		total: 3,
		zone: "UTC",
		nextOffset: 2,
		complete: true,
		rows: [record("entry-a", "Pad thai"), record("entry-b", "Ramen")],
	},
};

const conflict = new AuthenticatedApiError({
	cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
});

const wideEdge = { compact: false, intent: "none", owner: "kernel" } as const;

const keyRow = (id: string, name: string) => ({
	name,
	start: "abc",
	expiresAt: null,
	lastUsedAt: null,
	id: ApiKeyId.make(id),
	scopes: ["ryot:read"],
	createdAt: "2026-01-01T00:00:00.000Z",
});

const mount = (
	value: QuestionLibrary,
	write?: (change: QuestionEdit["change"]) => Effect.Effect<void, AuthenticatedApiError>,
) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			const runs: unknown[] = [];
			const edits: QuestionEdit[] = [];
			const view = mountHostedTestScreen(
				<EdgeContext.Provider value={wideEdge}>
					<QuestionAccess library={value} />
				</EdgeContext.Provider>,
				{
					query: () =>
						Effect.succeed({
							data: {
								keys: {
									type: "rows",
									items: [keyRow(homeKey, "Home server")],
									pageInfo: { limit: 50, hasMore: false, nextCursor: null },
								},
							},
						}),
					layer: makeApplicationsApi({
						runQuestion: (_scope, request) =>
							Effect.sync(() => {
								runs.push(request.payload);
								return pages[request.payload.offset ?? 0];
							}),
						editQuestions: (_scope, request) =>
							Effect.gen(function* () {
								edits.push(request.payload);
								yield* write?.(request.payload.change) ?? Effect.void;
								return { revision: request.payload.revision + 1 };
							}),
					}),
				},
			);
			return { ...view, runs, edits };
		}),
		(view) => Effect.promise(view.dispose),
	);

const openDialog = () =>
	Effect.gen(function* () {
		fireEvent.click(
			yield* Effect.promise(() => screen.findByRole("button", { name: "Manage access" })),
		);
		return yield* Effect.promise(() => screen.findByRole("dialog", { name: "Question access" }));
	});

it.live(
	"gives chosen details and every record across pages, without future entries",
	() =>
		Effect.gen(function* () {
			const view = yield* mount(library());
			const dialog = yield* openDialog();
			yield* Effect.promise(() => within(dialog).findByRole("checkbox", { name: /Pad thai/ }));
			expect(within(dialog).queryByRole("checkbox", { name: "Snaps" })).toBeNull();
			expect(within(dialog).queryByRole("checkbox", { name: "Gone" })).toBeNull();
			expect(within(dialog).getByText("Never your photos")).toBeTruthy();
			expect(
				within(dialog)
					.getByRole("checkbox", { name: /Include future entries/ })
					.getAttribute("aria-checked"),
			).toBe("false");
			fireEvent.click(within(dialog).getByRole("radio", { name: "Home server" }));
			fireEvent.click(within(dialog).getByRole("checkbox", { name: "Cost" }));
			fireEvent.click(within(dialog).getByRole("checkbox", { name: "All 3 records" }));
			fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("dialog", { name: "Question access" })).toBeNull()),
			);
			expect(view.runs.slice(0, 2)).toEqual([
				{ question: { group: "entry", source: "meals" } },
				{ offset: 2, question: { group: "entry", source: "meals" } },
			]);
			expect(view.edits).toEqual([
				{
					revision: 7,
					change: {
						kind: "grant",
						grant: {
							future: false,
							keyId: homeKey,
							source: "meals",
							fields: ["cost"],
							keys: ["entry-a", "entry-b", "entry-c"],
						},
					},
				},
			]);
		}),
	testTimeout,
);

it.live(
	"requires a recipient and something to share, then shares only future entries",
	() =>
		Effect.gen(function* () {
			const view = yield* mount(library());
			const dialog = yield* openDialog();
			yield* Effect.promise(() => within(dialog).findByRole("checkbox", { name: /Ramen/ }));
			fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));
			yield* Effect.promise(() => within(dialog).findByText("Choose who can see these records."));
			expect(
				within(dialog).getByText("Choose at least one record or include future entries."),
			).toBeTruthy();
			fireEvent.click(within(dialog).getByRole("radio", { name: "Ryo" }));
			fireEvent.click(within(dialog).getByRole("checkbox", { name: /Include future entries/ }));
			fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));
			yield* Effect.promise(() => waitFor(() => expect(view.edits).toHaveLength(1)));
			expect(view.edits[0]?.change).toEqual({
				kind: "grant",
				grant: { keys: [], fields: [], keyId: null, future: true, source: "meals" },
			});
		}),
	testTimeout,
);

it.live(
	"revokes one existing grant and keeps the dialog open",
	() =>
		Effect.gen(function* () {
			const view = yield* mount(
				library([
					{ future: true, keyId: homeKey, source: "meals", fields: ["cost"], keys: ["entry-a"] },
				]),
			);
			const dialog = yield* openDialog();
			yield* Effect.promise(() => within(dialog).findByText("Home server · Meals"));
			expect(within(dialog).getByText("1 record, plus future entries")).toBeTruthy();
			fireEvent.click(
				within(dialog).getByRole("button", { name: "Revoke access for Home server to Meals" }),
			);
			yield* Effect.promise(() => waitFor(() => expect(view.edits).toHaveLength(1)));
			expect(view.edits[0]).toEqual({
				revision: 7,
				change: { kind: "revoke", keyId: homeKey, source: "meals" },
			});
			expect(screen.getByRole("dialog", { name: "Question access" })).toBeTruthy();
		}),
	testTimeout,
);

it.live(
	"starts from an existing grant for the chosen recipient and reports conflicts",
	() =>
		Effect.gen(function* () {
			const view = yield* mount(
				library([
					{ keyId: null, future: false, source: "meals", keys: ["entry-b"], fields: ["cuisine"] },
				]),
				() => Effect.fail(conflict),
			);
			const dialog = yield* openDialog();
			yield* Effect.promise(() => within(dialog).findByRole("checkbox", { name: /Ramen/ }));
			fireEvent.click(within(dialog).getByRole("radio", { name: "Ryo" }));
			expect(
				within(dialog).getByRole("checkbox", { name: /Ramen/ }).getAttribute("aria-checked"),
			).toBe("true");
			expect(
				within(dialog).getByRole("checkbox", { name: "Cuisine" }).getAttribute("aria-checked"),
			).toBe("true");
			fireEvent.click(within(dialog).getByRole("checkbox", { name: /Pad thai/ }));
			fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));
			yield* Effect.promise(() =>
				within(dialog).findByText(
					"Question access changed somewhere else. Review it and try again.",
				),
			);
			expect(view.edits[0]?.change).toEqual({
				kind: "grant",
				grant: {
					keyId: null,
					future: false,
					source: "meals",
					fields: ["cuisine"],
					keys: ["entry-b", "entry-a"],
				},
			});
		}),
	testTimeout,
);
