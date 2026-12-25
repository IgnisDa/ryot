import { expect } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { fireEvent, getByLabelText, getByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act, useRef } from "react";

import { clickRyotElement, mountRyotClient } from "../../tests/client/test-support";
import { useMediaCopies } from "./ownership";

function Copies() {
	const triggerRef = useRef<null | HTMLButtonElement>(null);
	const { item, dialogs } = useMediaCopies({
		triggerRef,
		compact: false,
		entityId: "title",
		entityName: "Title",
		entitySchemaSlug: "movie",
	});
	return (
		<>
			<button type="button" ref={triggerRef} onClick={item.onSelect}>
				{item.label}
			</button>
			{dialogs}
		</>
	);
}

const copies = (items: readonly { readonly id: string; readonly properties: object }[]) => () =>
	Effect.succeed({
		data: {
			copies: {
				type: "rows",
				pageInfo: { limit: 30, hasMore: false, nextCursor: null },
				items: items.map((item) => ({
					...item,
					name: "Title",
					entityId: "title",
					entitySchemaSlug: "movie",
				})),
			},
		},
	});

const editFirstCopy = (mounted: ReturnType<typeof mountRyotClient>) =>
	Effect.gen(function* () {
		clickRyotElement(getByRole(mounted.container, "button", { name: "Owned copies" }));
		yield* Effect.promise(() => mounted.advance(0));
		const dialog = getByRole(document.body, "dialog", { name: "Owned copies" });
		clickRyotElement(getByRole(dialog, "button", { name: "Copy options" }));
		return dialog;
	});

it.live("saves an edited copy's details without its provenance", () =>
	Effect.gen(function* () {
		const requests: unknown[] = [];
		const mounted = mountRyotClient(
			{
				invokeOperation: (request) =>
					Effect.sync(() => {
						requests.push(request);
						return { committed: { events: [] }, value: { copyId: "manual:disc" } };
					}),
				query: copies([
					{
						id: "manual:disc",
						properties: {
							is3d: true,
							origin: "manual",
							format: "uhd-blu-ray",
							acquiredOn: "2026-01-02",
						},
					},
				]),
			},
			<Copies />,
		);
		try {
			yield* editFirstCopy(mounted);
			clickRyotElement(getByRole(document.body, "menuitem", { name: "Edit copy" }));
			const editor = getByRole(document.body, "dialog", { name: "Edit copy" });
			const owned = getByLabelText(editor, /^Owned on/, { selector: "input" });
			expect(owned).toHaveProperty("value", "2026-01-02");
			act(() => {
				fireEvent.change(owned, { target: { value: "" } });
			});
			clickRyotElement(getByRole(editor, "button", { name: "Save" }));
			yield* Effect.promise(() => waitFor(() => expect(requests).toHaveLength(1)));
			expect(requests[0]).toHaveProperty("input", {
				action: "update",
				copyId: "manual:disc",
				details: { is3d: true, format: "uhd-blu-ray" },
			});
		} finally {
			mounted.unmount();
		}
	}),
);
