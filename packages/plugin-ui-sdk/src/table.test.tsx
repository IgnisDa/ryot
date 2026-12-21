import { describe, expect, it } from "bun:test";

import { fireEvent, screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { DataTable, type DataTableColumn } from "./table";

type Person = { readonly id: string; readonly name: string };

const columns: ReadonlyArray<DataTableColumn<Person>> = [
	{
		id: "name",
		header: "Name",
		cell: ({ name }) => name,
		cellClassName: "body-cell",
		headerClassName: "header-cell",
	},
];

describe("DataTable", () => {
	it("preserves cell state when supplied rows and columns reorder and more rows arrive", () => {
		const first = { id: "first", name: "First" };
		const second = { id: "second", name: "Second" };
		const third = { id: "third", name: "Third" };
		const editable: DataTableColumn<Person> = {
			id: "note",
			header: "Note",
			cell: (person) => <input defaultValue={person.name} aria-label={`Note for ${person.name}`} />,
		};
		const { rerender } = render(
			<DataTable
				data={[first, second]}
				getRowId={({ id }) => id}
				columns={[...columns, editable]}
			/>,
		);
		const note = screen.getByRole("textbox", { name: "Note for First" });
		const cell = note.closest("td");
		const row = note.closest("tr");
		fireEvent.change(note, { target: { value: "Edited" } });

		rerender(
			<DataTable
				getRowId={({ id }) => id}
				data={[second, first, third]}
				columns={[editable, ...columns]}
			/>,
		);
		expect(screen.getByRole("textbox", { name: "Note for First" })).toBe(note);
		expect(screen.getByDisplayValue("Edited")).toBe(note);
		expect(note.closest("td")).toBe(cell);
		expect(note.closest("tr")).toBe(row);
		expect(screen.getAllByRole("row").map((item) => item.textContent)).toEqual([
			"NoteName",
			"Second",
			"First",
			"Third",
		]);
	});

	it("keeps each custom multirow group keyed without evaluating default cells", () => {
		const cells: string[] = [];
		const first = { id: "first", name: "First" };
		const second = { id: "second", name: "Second" };
		const configured: ReadonlyArray<DataTableColumn<Person>> = [
			...columns,
			{
				id: "detail",
				header: "Detail",
				cell: ({ id }) => {
					cells.push(id);
					return id;
				},
			},
		];
		const renderRow = (person: Person) => (
			<>
				<tr>
					<td colSpan={2}>{person.name}</td>
				</tr>
				<tr>
					<td colSpan={2}>
						<input defaultValue={person.name} aria-label={`Detail for ${person.name}`} />
					</td>
				</tr>
			</>
		);
		const bodyEndRows = [{ id: "status", content: <p role="status">More rows available</p> }];
		const { rerender } = render(
			<DataTable
				columns={configured}
				renderRow={renderRow}
				data={[first, second]}
				getRowId={({ id }) => id}
				bodyEndRows={bodyEndRows}
			/>,
		);
		const firstRow = screen.getByText("First").closest("tr");
		const detail = screen.getByRole("textbox", { name: "Detail for First" });
		const detailRow = detail.closest("tr");
		const statusRow = screen.getByRole("status").closest("tr");
		fireEvent.change(detail, { target: { value: "Edited detail" } });

		rerender(
			<DataTable
				columns={configured}
				renderRow={renderRow}
				data={[second, first]}
				getRowId={({ id }) => id}
				bodyEndRows={bodyEndRows}
			/>,
		);
		expect(screen.getByText("First").closest("tr")).toBe(firstRow);
		expect(screen.getByDisplayValue("Edited detail")).toBe(detail);
		expect(detail.closest("tr")).toBe(detailRow);
		expect(screen.getByRole("status").closest("tr")).toBe(statusRow);
		expect(screen.getByRole("status").closest("td")?.getAttribute("colspan")).toBe("2");
		expect(screen.getAllByRole("row").map((row) => row.textContent)).toEqual([
			"NameDetail",
			"Second",
			"",
			"First",
			"",
			"More rows available",
		]);
		expect(cells).toEqual([]);
	});
});
