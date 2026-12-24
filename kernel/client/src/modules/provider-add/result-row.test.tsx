import { describe, expect, it } from "bun:test";

import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { fireEvent, render, screen } from "@testing-library/react";

import {
	testI18nWrapper,
	testMessage,
	testMessageCatalog,
} from "#/modules/i18n/provider.test-support";
import type { ProviderEntityImportEntry } from "#/modules/provider-add/import-controller";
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
				ready
				item={item}
				actions={[]}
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
				ready
				item={item}
				actions={[]}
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
				ready
				item={item}
				actions={[]}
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
				ready
				item={item}
				actions={[]}
				onAdd={onAdd}
				artworkShape={null}
				entry={{ status: "idle" }}
				linkedEntityId={undefined}
			/>,
		);
		expect(view.container.firstElementChild?.getAttribute("aria-busy")).toBeNull();
	});

	it("records the pressed action and retries with it", () => {
		const adds: Array<string | undefined> = [];
		const row = (entry: ProviderEntityImportEntry) => (
			<ProviderSearchResultRow
				ready
				item={item}
				entry={entry}
				artworkShape={null}
				linkedEntityId={undefined}
				onAdd={(eventSchemaSlug) => {
					adds.push(eventSchemaSlug);
				}}
				actions={[
					{ icon: "bookmark", eventSchemaSlug: "planned", label: testMessage("Plan it") },
					{ icon: "plus", eventSchemaSlug: null, label: testMessage("Keep it") },
				]}
			/>
		);
		const view = render(row({ status: "idle" }), {
			wrapper: testI18nWrapper([testMessageCatalog("Plan it", "Keep it")]),
		});

		fireEvent.click(screen.getByRole("button", { name: "Keep it: Fixture item" }));
		fireEvent.click(screen.getByRole("button", { name: "Plan it: Fixture item" }));
		view.rerender(
			row({ status: "failed", message: kernelMessage("client.provider-add.import.failed") }),
		);
		fireEvent.click(screen.getByRole("button", { name: "Retry adding Fixture item" }));
		expect(adds).toEqual([undefined, "planned", "planned"]);
	});
});
