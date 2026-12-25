import { expect } from "bun:test";

import { EntityId } from "@ryot-io/contract/schema/brands";
import { type RyotClientAdapter, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { RyotProvider } from "@ryot-io/plugin-client-sdk/react";
import { createTestRyotClock } from "@ryot-io/plugin-client-sdk/testing";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";

import { AddToCollection } from "./add-to-collection";

const rows = (items: readonly unknown[]) => ({
	items,
	type: "rows",
	pageInfo: { limit: 30, hasMore: false, nextCursor: null },
});

const noteFields = [{ key: "notes", type: "text", label: "Notes", required: true }];

const mountManager = (
	options: {
		readonly failFirstSave?: boolean;
		readonly collectionId?: EntityId;
		readonly membershipFields?: typeof noteFields;
	} = {},
) => {
	const { membershipFields = [] } = options;
	let properties: unknown;
	let attempts = 0;
	const requests: unknown[] = [];
	const outcomes: string[] = [];
	const adapter: Partial<RyotClientAdapter> = {
		mutateCollection: (request) =>
			Effect.suspend(() => {
				requests.push(request);
				if (options.failFirstSave && attempts++ === 0) {
					return Effect.fail(new RyotClientError({ reason: "transport" }));
				}
				properties = request.action === "upsert-membership" ? request.input.properties : undefined;
				return Effect.succeed({
					memberOf: {
						id: "membership-1",
						sourceEntityId: "entity-1",
						properties: properties ?? {},
						targetEntityId: "collection-1",
						relationshipSchemaPluginId: null,
						createdAt: "2026-10-22T00:00:00Z",
						relationshipSchemaSlug: "member-of",
					},
				});
			}),
		query: (document) =>
			Effect.sync(() => {
				const { queries } = bindTestRequest(document);
				if ("target" in queries) {
					return { data: { target: rows([{ restriction: null, name: "Example item" }]) } };
				}
				if ("collections" in queries) {
					return {
						data: {
							collections: rows([
								{
									membershipFields,
									name: "Favourites",
									id: "collection-1",
									added: properties !== undefined,
								},
							]),
						},
					};
				}
				if ("collection" in queries) {
					return {
						data: {
							collection: rows([
								{ name: "Favourites", entityId: "collection-1", properties: { membershipFields } },
							]),
						},
					};
				}
				return { data: { membership: rows(properties === undefined ? [] : [{ properties }]) } };
			}),
	};
	const ryot = createTestRyotClock(adapter);
	const view = render(
		<RyotProvider runtime={ryot.runtime}>
			<AddToCollection
				collectionId={options.collectionId}
				entityId={EntityId.make("entity-1")}
				onSaved={() => outcomes.push("saved")}
				onClose={() => outcomes.push("cancelled")}
				onRemoved={() => outcomes.push("removed")}
			/>
		</RyotProvider>,
		{ wrapper: testI18nWrapper() },
	);
	return {
		requests,
		outcomes,
		disposeView: () => {
			view.unmount();
			return ryot.dispose();
		},
	};
};

it.live(
	"adds membership details without closing the manager",
	() =>
		Effect.gen(function* () {
			const view = mountManager({ membershipFields: noteFields });
			try {
				yield* Effect.promise(() =>
					screen.findByRole("dialog", { name: "Collections for Example item" }),
				);
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Favourites" })),
				);
				const notes = yield* Effect.promise(() => screen.findByRole("textbox", { name: /Notes/ }));
				fireEvent.change(notes, { target: { value: "First note" } });
				fireEvent.click(screen.getByRole("button", { name: "Add to collection" }));
				yield* Effect.promise(() => screen.findByRole("button", { name: /Favourites\s*Added/ }));
				expect(view.outcomes).toEqual([]);
				expect(view.requests).toEqual([
					{
						action: "upsert-membership",
						input: {
							entityId: "entity-1",
							mode: "add-if-absent",
							collectionId: "collection-1",
							properties: { notes: "First note" },
						},
					},
				]);
				fireEvent.click(screen.getByRole("button", { name: "Done" }));
				expect(view.outcomes).toEqual(["saved"]);
			} finally {
				yield* Effect.promise(view.disposeView);
			}
		}),
	testTimeout,
);

it.live(
	"keeps membership inputs after a failed save and reports the change only on Done",
	() =>
		Effect.gen(function* () {
			const view = mountManager({ failFirstSave: true, membershipFields: noteFields });
			try {
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Favourites" })),
				);
				const notes = yield* Effect.promise(() => screen.findByRole("textbox", { name: /Notes/ }));
				fireEvent.change(notes, { target: { value: "Keep this note" } });
				fireEvent.click(screen.getByRole("button", { name: "Add to collection" }));
				yield* Effect.promise(() => screen.findByText("The item couldn't be added. Try again."));
				expect(notes.getAttribute("value")).toBe("Keep this note");
				expect(view.outcomes).toEqual([]);
				fireEvent.click(screen.getByRole("button", { name: "Add to collection" }));
				yield* Effect.promise(() => screen.findByRole("button", { name: /Favourites\s*Added/ }));
				fireEvent.click(screen.getByRole("button", { name: "Done" }));
				expect(view.outcomes).toEqual(["saved"]);
			} finally {
				yield* Effect.promise(view.disposeView);
			}
		}),
	testTimeout,
);

it.live(
	"adds at once when the collection asks for nothing, and closes after leaving the one it opened on",
	() =>
		Effect.gen(function* () {
			const view = mountManager({ failFirstSave: true });
			try {
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Favourites" })),
				);
				yield* Effect.promise(() => screen.findByText("The item couldn't be added. Try again."));
				fireEvent.click(screen.getByRole("button", { name: "Favourites" }));
				yield* Effect.promise(() => screen.findByRole("button", { name: /Favourites\s*Added/ }));
				fireEvent.click(screen.getByRole("button", { name: "Done" }));
				expect(view.outcomes).toEqual(["saved"]);
			} finally {
				yield* Effect.promise(view.disposeView);
			}
			const viewed = mountManager({ collectionId: EntityId.make("collection-1") });
			try {
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Add to collection" })),
				);
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: /Favourites\s*Added/ })),
				);
				fireEvent.click(
					yield* Effect.promise(() =>
						screen.findByRole("button", { name: "Remove from collection" }),
					),
				);
				const confirmation = yield* Effect.promise(() => screen.findByRole("alertdialog"));
				fireEvent.click(
					within(confirmation).getByRole("button", { name: "Remove from collection" }),
				);
				yield* Effect.promise(() => waitFor(() => expect(viewed.outcomes).toEqual(["removed"])));
			} finally {
				yield* Effect.promise(viewed.disposeView);
			}
		}),
	testTimeout,
);
