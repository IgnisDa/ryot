import { describe, expect, it } from "bun:test";

import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { fireEvent, render, screen } from "@testing-library/react";

import {
	testI18nWrapper,
	testMessage,
	testMessageCatalog,
} from "#/modules/i18n/provider.test-support";
import { ProviderSearchResultRow } from "#/modules/provider-add/result-row";

const item = { externalId: "fixture", title: "Fixture item" };

describe("provider search result row", () => {
	it("shows the queued and importing states and clears the busy state when idle", () => {
		let addCount = 0;
		const onAdd = () => {
			addCount += 1;
		};
		const view = render(
			<ProviderSearchResultRow
				item={item}
				onAdd={onAdd}
				artworkShape={null}
				entry={{ status: "idle" }}
				linkedEntityId={undefined}
			/>,
			{ wrapper: testI18nWrapper() },
		);

		fireEvent.click(screen.getByRole("button", { name: "Add Fixture item" }));
		expect(addCount).toBe(1);

		view.rerender(
			<ProviderSearchResultRow
				item={item}
				onAdd={onAdd}
				artworkShape={null}
				linkedEntityId={undefined}
				entry={{ status: "queued" }}
			/>,
		);
		expect(
			screen.getByRole("status", { name: "Waiting to add Fixture item" }).textContent,
		).toContain("Waiting to add");
		expect(screen.queryByRole("button", { name: "Add Fixture item" })).toBeNull();

		view.rerender(
			<ProviderSearchResultRow
				item={item}
				onAdd={onAdd}
				artworkShape={null}
				linkedEntityId={undefined}
				entry={{ status: "importing" }}
			/>,
		);
		const status = screen.getByRole("status", { name: "Adding Fixture item" });
		expect(status.textContent).toContain("Adding…");
		expect(status.querySelector('[aria-hidden="true"]')).not.toBeNull();
		expect(view.container.firstElementChild?.getAttribute("aria-busy")).toBe("true");

		view.rerender(
			<ProviderSearchResultRow
				item={item}
				onAdd={onAdd}
				artworkShape={null}
				entry={{ status: "idle" }}
				linkedEntityId={undefined}
			/>,
		);
		expect(view.container.firstElementChild?.getAttribute("aria-busy")).toBeNull();
	});

	it("adds with the entry event, retries with it, and hides it without a label", () => {
		const adds: boolean[] = [];
		const onAdd = (withEntryEvent: boolean) => {
			adds.push(withEntryEvent);
		};
		const view = render(
			<ProviderSearchResultRow
				item={item}
				onAdd={onAdd}
				artworkShape={null}
				entry={{ status: "idle" }}
				linkedEntityId={undefined}
				entryEventLabel={testMessage("Add to backlog")}
			/>,
			{ wrapper: testI18nWrapper([testMessageCatalog("Add to backlog")]) },
		);

		fireEvent.click(screen.getByRole("button", { name: "Add to backlog: Fixture item" }));
		fireEvent.click(screen.getByRole("button", { name: "Add Fixture item" }));
		expect(adds).toEqual([true, false]);

		fireEvent.click(screen.getByRole("button", { name: "Add to backlog: Fixture item" }));
		view.rerender(
			<ProviderSearchResultRow
				item={item}
				onAdd={onAdd}
				artworkShape={null}
				linkedEntityId={undefined}
				entryEventLabel={testMessage("Add to backlog")}
				entry={{ status: "failed", message: kernelMessage("client.provider-add.import.failed") }}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Retry adding Fixture item" }));
		expect(adds).toEqual([true, false, true, true]);

		view.rerender(
			<ProviderSearchResultRow
				item={item}
				onAdd={onAdd}
				artworkShape={null}
				entry={{ status: "idle" }}
				linkedEntityId={undefined}
			/>,
		);
		expect(screen.queryByRole("button", { name: "Add to backlog: Fixture item" })).toBeNull();
		expect(screen.getByRole("button", { name: "Add Fixture item" })).toBeTruthy();
	});
});
