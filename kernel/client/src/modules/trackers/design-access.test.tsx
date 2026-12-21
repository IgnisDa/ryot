import { expect } from "bun:test";

import type { ContractRequest } from "@ryot-io/contract/client";
import { ApplicationConflict } from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { ApiKeyId } from "@ryot-io/contract/schema/brands";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { makeAuthenticatedApiStub } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";
import { EdgeContext } from "#/modules/shell/authenticated-shell-context";

import { TrackerDesignAccess } from "./design-access";

type Read = Pick<Access, "grant" | "revision">;
type Access = ContractRequest<"applications", "setDesignAccess">["payload"];

const tracker: TrackerDefinition = {
	fields: [],
	revision: 4,
	retired: false,
	id: "tracker-1",
	name: "Journal",
	entryName: "Note",
	hintFieldId: null,
	itemName: "Subject",
	itemTypeId: "type-1",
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

const wideEdge = { compact: false, intent: "none", owner: "kernel" } as const;

const conflict = new AuthenticatedApiError({
	cause: new ApplicationConflict({ reason: { code: "application-stale" } }),
});

const mountAccess = (options: {
	readonly reads: () => Read;
	readonly write?: (attempt: number) => Effect.Effect<void, AuthenticatedApiError>;
}) => {
	const writes: Access[] = [];
	let refreshes = 0;
	const view = mountHostedTestScreen(
		<EdgeContext.Provider value={wideEdge}>
			<TrackerDesignAccess
				disabled={false}
				tracker={tracker}
				onRefresh={() => {
					refreshes += 1;
				}}
			/>
		</EdgeContext.Provider>,
		{
			query: (request) => {
				const { queries } = bindTestRequest(request);
				expect(Object.keys(queries)).toEqual(["keys"]);
				return Effect.succeed({
					data: {
						keys: {
							type: "rows",
							pageInfo: { limit: 50, hasMore: false, nextCursor: null },
							items: [
								key(homeKey, "Home server"),
								key("key-unnamed", null),
								key("key-old", "Old laptop", "1970-01-01T00:00:00.000Z"),
							],
						},
					},
				});
			},
			layer: makeAuthenticatedApiStub({
				applications: {
					designAccess: (_scope, request) =>
						Effect.sync(() => {
							expect(request.query).toEqual({ trackerId: "tracker-1" });
							return options.reads();
						}),
					setDesignAccess: (_scope, request) =>
						Effect.gen(function* () {
							writes.push(request.payload);
							yield* options.write?.(writes.length) ?? Effect.void;
							return { grant: request.payload.grant, revision: request.payload.revision + 1 };
						}),
				},
			}),
		},
	);
	return { ...view, writes, refreshes: () => refreshes };
};

const openDialog = () =>
	Effect.gen(function* () {
		fireEvent.click(yield* Effect.promise(() => screen.findByRole("button", { name: "Manage" })));
		return yield* Effect.promise(() => screen.findByRole("dialog", { name: "Design access" }));
	});

it.live(
	"gives one named agent access to the saved design",
	() =>
		Effect.gen(function* () {
			const view = mountAccess({ reads: () => ({ revision: 2, grant: null }) });
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const dialog = yield* openDialog();
			yield* Effect.promise(() => within(dialog).findByRole("radio", { name: "Home server" }));
			expect(within(dialog).getByRole("radio", { name: "Ryo" })).toBeTruthy();
			expect(within(dialog).getAllByRole("radio")).toHaveLength(2);
			expect(
				within(dialog).getByText(
					"Any change to this tracker ends access, unless the agent with access made it.",
				),
			).toBeTruthy();
			fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));
			yield* Effect.promise(() =>
				within(dialog).findByText("Choose who can see this tracker's design."),
			);
			expect(view.writes).toHaveLength(0);
			fireEvent.click(within(dialog).getByRole("radio", { name: "Home server" }));
			fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("dialog", { name: "Design access" })).toBeNull()),
			);
			expect(view.writes).toEqual([
				{ revision: 2, trackerRevision: 4, trackerId: "tracker-1", grant: { keyId: homeKey } },
			]);
		}),
	testTimeout,
);

it.live(
	"switches access to another agent and revokes it",
	() =>
		Effect.gen(function* () {
			const view = mountAccess({ reads: () => ({ revision: 5, grant: { keyId: homeKey } }) });
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const dialog = yield* openDialog();
			const home = yield* Effect.promise(() =>
				within(dialog).findByRole("radio", { name: "Home server" }),
			);
			expect(home.getAttribute("aria-checked")).toBe("true");
			expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();
			fireEvent.click(within(dialog).getByRole("radio", { name: "Ryo" }));
			fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(screen.queryByRole("dialog", { name: "Design access" })).toBeNull()),
			);
			const reopened = yield* openDialog();
			yield* Effect.promise(() => within(reopened).findByRole("radio", { name: "Home server" }));
			fireEvent.click(within(reopened).getByRole("button", { name: "Revoke access" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(2)));
			expect(view.writes.map(({ grant }) => grant)).toEqual([{ keyId: null }, null]);
		}),
	testTimeout,
);

it.live(
	"reloads access and the tracker after a conflicting change",
	() =>
		Effect.gen(function* () {
			let reads = 0;
			const view = mountAccess({
				write: (attempt) => (attempt === 1 ? Effect.fail(conflict) : Effect.void),
				reads: () => {
					reads += 1;
					return reads === 1
						? { revision: 2, grant: null }
						: { revision: 3, grant: { keyId: null } };
				},
			});
			yield* Effect.addFinalizer(() => Effect.promise(view.dispose));
			const dialog = yield* openDialog();
			fireEvent.click(
				yield* Effect.promise(() => within(dialog).findByRole("radio", { name: "Home server" })),
			);
			fireEvent.click(within(dialog).getByRole("button", { name: "Give access" }));
			yield* Effect.promise(() =>
				within(dialog).findByText(
					"This tracker or its design access changed somewhere else. Review it and try again.",
				),
			);
			expect(view.refreshes()).toBe(1);
			yield* Effect.promise(() =>
				waitFor(() =>
					expect(
						within(dialog).getByRole("radio", { name: "Ryo" }).getAttribute("aria-checked"),
					).toBe("true"),
				),
			);
			fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
			yield* Effect.promise(() => waitFor(() => expect(view.writes).toHaveLength(2)));
			expect(view.writes[1]).toMatchObject({ revision: 3, grant: { keyId: null } });
		}),
	testTimeout,
);
