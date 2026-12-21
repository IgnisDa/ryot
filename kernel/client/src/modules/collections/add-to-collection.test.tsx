import { expect } from "bun:test";

import { EntityId } from "@ryot-io/contract/schema/brands";
import { type RyotClientAdapter, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { RyotProvider } from "@ryot-io/plugin-client-sdk/react";
import { createTestRyotClock } from "@ryot-io/plugin-client-sdk/testing";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, render, screen } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { testI18nWrapper } from "#/modules/i18n/provider.test-support";

import { AddToCollection } from "./add-to-collection";

const rows = (items: readonly unknown[]) => ({
	items,
	type: "rows",
	pageInfo: { limit: 30, hasMore: false, nextCursor: null },
});

const mountManager = (options: { readonly failFirstSave?: boolean } = {}) => {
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
				if (request.action === "upsert-membership") {
					properties = request.input.properties;
				}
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
								{ id: "collection-1", name: "Favourites", added: properties !== undefined },
							]),
						},
					};
				}
				if ("collection" in queries) {
					return {
						data: {
							collection: rows([
								{
									name: "Favourites",
									entityId: "collection-1",
									properties: {
										membershipFields: [
											{ key: "notes", type: "text", label: "Notes", required: true },
										],
									},
								},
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
			const view = mountManager();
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
			const view = mountManager({ failFirstSave: true });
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
