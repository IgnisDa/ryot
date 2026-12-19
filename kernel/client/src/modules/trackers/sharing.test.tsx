import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import { ApplicationConflict } from "@ryot-io/contract/modules/applications/schemas";
import type {
	TrackerAccess,
	TrackerDefinition,
} from "@ryot-io/contract/modules/applications/trackers";
import { ApiKeyId } from "@ryot-io/contract/schema/brands";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeApplicationsApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { TrackerRecords } from "./records";
import type { TrackerRecordEntry } from "./records-service";
import { EntrySharing } from "./sharing";

type Access = typeof TrackerAccess.Type;
type SetRequest = ContractRequest<"applications", "setTrackerAccess">["payload"];

const definition: TrackerDefinition = {
	revision: 7,
	retired: false,
	id: "tracker-1",
	name: "Tracker",
	hintFieldId: null,
	itemName: "Subject",
	entryName: "Session",
	itemTypeId: "type-1",
	fields: [
		{ id: "note", options: [], name: "Note", kind: "text", maximum: null, retired: false },
		{ id: "again", options: [], name: "Again", maximum: null, retired: false, kind: "boolean" },
		{ options: [], kind: "text", id: "skipped", maximum: null, retired: false, name: "Skipped" },
		{ id: "list", options: [], name: "List", maximum: null, retired: false, kind: "ratings" },
		{ id: "spot", options: [], name: "Spot", maximum: null, retired: false, kind: "location" },
	],
};

const entry: TrackerRecordEntry = {
	id: "e1",
	revision: 3,
	itemId: "alpha",
	itemName: "Alpha",
	trackerId: "tracker-1",
	occurredAt: "2026-01-03T10:00:00.000Z",
	answers: {
		again: true,
		note: "Second note",
		spot: { latitude: 1, longitude: 2, kind: "location" },
		list: {
			kind: "ratings",
			rows: [{ id: "r1", rating: 4, again: null, name: "First", favorite: false }],
		},
	},
};

const key = (id: string, name: null | string, expiresAt: null | string = null) => ({
	name,
	expiresAt,
	start: "abc",
	lastUsedAt: null,
	id: ApiKeyId.make(id),
	scopes: ["ryot:read"],
	createdAt: "2026-01-01T00:00:00.000Z",
});

const homeKey = ApiKeyId.make("key-home");

const keys = [
	key(homeKey, "Home server"),
	key("key-unnamed", null),
	key("key-old", "Old laptop", "1970-01-01T00:00:00.000Z"),
];

const compactEdge = { compact: true, intent: "none", owner: "kernel" } as const;

const conflict = new AuthenticatedApiError({
	cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
});

const mountSharing = (options: {
	readonly records?: boolean;
	readonly reads: () => Access;
	readonly write?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
}) => {
	const writes: SetRequest[] = [];
	let closed = 0;
	const view = mountHostedTestScreen(
		options.records === true ? (
			<EdgeContext.Provider value={compactEdge}>
				<TrackerRecords trackerId="tracker-1" />
			</EdgeContext.Provider>
		) : (
			<EntrySharing
				entry={entry}
				placement="center"
				definition={definition}
				onClose={() => {
					closed += 1;
				}}
			/>
		),
		{
			query: (request) => {
				const { queries } = bindTestRequest(request);
				expect(Object.keys(queries)).toEqual(["keys"]);
				return Effect.succeed({
					data: {
						keys: {
							items: keys,
							type: "rows",
							pageInfo: { limit: 50, hasMore: false, nextCursor: null },
						},
					},
				});
			},
			layer: makeApplicationsApi({
				trackerAccess: (_scope, request) =>
					Effect.sync(() => {
						expect(request.query).toEqual({ entryId: "e1" });
						return options.reads();
					}),
				trackerPage: () =>
					Effect.succeed({
						items: [],
						definition,
						previous: null,
						nextItems: null,
						nextEntries: null,
						entries: [entry, { ...entry, id: "e2", answers: {} }],
					}),
				setTrackerAccess: (_scope, request) =>
					Effect.gen(function* () {
						writes.push(request.payload);
						yield* options.write?.(writes.length) ?? Effect.void;
						return { grant: request.payload.grant, revision: request.payload.revision + 1 };
					}),
			}),
		},
	);
	return { ...view, writes, closed: () => closed };
};

const dialog = () => screen.getByRole("dialog", { name: "Share answers" });

it.live(
	"grants chosen answers to one of the person's named keys",
	() =>
		Effect.gen(function* () {
			const view = mountSharing({ reads: () => ({ revision: 2, grant: null }) });
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => screen.findByRole("radio", { name: "Home server" }));
			const sharing = dialog();
			expect(within(sharing).getByRole("radio", { name: "Ryo" })).toBeTruthy();
			expect(within(sharing).queryByRole("radio", { name: "Old laptop" })).toBeNull();
			expect(within(sharing).getAllByRole("radio")).toHaveLength(2);
			expect(within(sharing).getAllByRole("checkbox")).toHaveLength(3);
			expect(within(sharing).queryByText("Skipped")).toBeNull();
			expect(within(sharing).queryByText("List")).toBeNull();
			expect(within(sharing).queryByText("Spot")).toBeNull();
			const item = within(sharing).getByRole("checkbox", { name: /^Item and entry count/ });
			expect(item.getAttribute("aria-checked")).toBe("false");
			fireEvent.click(item);
			fireEvent.click(within(sharing).getByRole("button", { name: "Share" }));
			yield* Effect.promise(() => within(sharing).findByText("Choose at least one answer."));
			expect(within(sharing).getByText("Choose who can see these answers.")).toBeTruthy();
			expect(view.writes).toHaveLength(0);
			fireEvent.click(within(sharing).getByRole("radio", { name: "Home server" }));
			fireEvent.click(within(sharing).getByRole("checkbox", { name: /^Note/ }));
			fireEvent.click(within(sharing).getByRole("button", { name: "Share" }));
			yield* Effect.promise(() => waitFor(() => expect(view.closed()).toBe(1)));
			expect(view.writes).toEqual([
				{
					revision: 2,
					entryId: "e1",
					entryRevision: 3,
					grant: { keyId: homeKey, includeItem: true, fieldIds: ["note"] },
				},
			]);
		}),
	testTimeout,
);

it.live(
	"keeps a granted item permission until the person revokes it",
	() =>
		Effect.gen(function* () {
			const view = mountSharing({
				reads: () => ({
					revision: 6,
					grant: { keyId: null, includeItem: true, fieldIds: ["again"] },
				}),
			});
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			yield* Effect.promise(() => screen.findByRole("radio", { name: "Ryo" }));
			const sharing = dialog();
			const item = within(sharing).getByRole("checkbox", { name: /^Item and entry count/ });
			expect(item.getAttribute("aria-checked")).toBe("true");
			fireEvent.click(item);
			fireEvent.click(within(sharing).getByRole("button", { name: "Save changes" }));
			yield* Effect.promise(() => waitFor(() => expect(view.closed()).toBe(1)));
			expect(view.writes).toHaveLength(1);
			expect(view.writes[0].grant).toStrictEqual({ keyId: null, fieldIds: ["again"] });
		}),
	testTimeout,
);

it.live(
	"shows the current grant and stops sharing it",
	() =>
		Effect.gen(function* () {
			const view = mountSharing({
				reads: () => ({ revision: 4, grant: { keyId: null, fieldIds: ["again", "removed"] } }),
			});
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const ryo = yield* Effect.promise(() => screen.findByRole("radio", { name: "Ryo" }));
			const sharing = dialog();
			expect(ryo.getAttribute("aria-checked")).toBe("true");
			expect(
				within(sharing)
					.getByRole("checkbox", { name: /^Again/ })
					.getAttribute("aria-checked"),
			).toBe("true");
			expect(
				within(sharing).getByRole("checkbox", { name: /^Note/ }).getAttribute("aria-checked"),
			).toBe("false");
			expect(within(sharing).queryByRole("button", { name: "Cancel" })).toBeNull();
			fireEvent.click(within(sharing).getByRole("button", { name: "Stop sharing" }));
			yield* Effect.promise(() => waitFor(() => expect(view.closed()).toBe(1)));
			expect(view.writes).toEqual([{ revision: 4, grant: null, entryId: "e1", entryRevision: 3 }]);
		}),
	testTimeout,
);

it.live(
	"reloads the latest sharing after a conflicting change",
	() =>
		Effect.gen(function* () {
			let reads = 0;
			const view = mountSharing({
				write: (attempt) => (attempt === 1 ? Effect.fail(conflict) : Effect.void),
				reads: () => {
					reads += 1;
					return reads === 1
						? { revision: 2, grant: null }
						: { revision: 5, grant: { keyId: homeKey, fieldIds: ["note"] } };
				},
			});
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("radio", { name: "Ryo" })));
			const sharing = dialog();
			fireEvent.click(within(sharing).getByRole("checkbox", { name: /^Again/ }));
			fireEvent.click(within(sharing).getByRole("button", { name: "Share" }));
			yield* Effect.promise(() =>
				within(sharing).findByText(
					"Sharing for this entry changed somewhere else. Review it and try again.",
				),
			);
			yield* Effect.promise(() =>
				waitFor(() =>
					expect(
						within(sharing)
							.getByRole("radio", { name: "Home server" })
							.getAttribute("aria-checked"),
					).toBe("true"),
				),
			);
			fireEvent.click(within(sharing).getByRole("button", { name: "Save changes" }));
			yield* Effect.promise(() => waitFor(() => expect(view.closed()).toBe(1)));
			expect(view.writes.map((write) => [write.revision, write.entryRevision])).toEqual([
				[2, 3],
				[5, 3],
			]);
			expect(view.writes[1].grant).toEqual({ keyId: homeKey, fieldIds: ["note"] });
		}),
	testTimeout,
);

it.live(
	"opens sharing from a history entry that has answers",
	() =>
		Effect.gen(function* () {
			const view = mountSharing({ records: true, reads: () => ({ revision: 1, grant: null }) });
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			fireEvent.click(yield* Effect.promise(() => screen.findByRole("radio", { name: "History" })));
			const share = yield* Effect.promise(() =>
				screen.findAllByRole("button", { name: /^Share answers from Alpha/ }),
			);
			expect(share).toHaveLength(1);
			fireEvent.click(share[0]);
			yield* Effect.promise(() => screen.findByRole("radio", { name: "Ryo" }));
			expect(within(dialog()).getByRole("button", { name: "Cancel" })).toBeTruthy();
		}),
	testTimeout,
);
