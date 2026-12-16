import { describe, expect, it } from "bun:test";

import { fireEvent, screen } from "@testing-library/react";

import { render } from "./i18n.test-support";
import { JsonSchemaValues } from "./json-schema-values";

const schema = {
	type: "object",
	$defs: {
		Reading: { type: "object", properties: { metricId: { type: "string", title: "Metric" } } },
	},
	properties: {
		internalKey: { type: "string" },
		pinned: { type: "boolean", title: "Pinned" },
		occurredAt: { type: "string", title: "Taken" },
		tags: { type: "array", title: "Tags", items: { type: "string" } },
		values: { type: "array", title: "Readings", items: { $ref: "#/$defs/Reading" } },
		comment: {
			anyOf: [
				{ type: "string", title: "Comment" },
				{ type: "null", title: "Comment" },
			],
		},
	},
};

describe("JsonSchemaValues", () => {
	it("labels fields from schema titles in schema order and leaves out untitled fields", () => {
		const { container } = render(
			<JsonSchemaValues
				schema={schema}
				value={{
					extra: 1,
					pinned: false,
					comment: null,
					tags: ["a", "b"],
					internalKey: "secret-slug",
					occurredAt: "2026-11-13T08:10:00Z",
					values: [{ value: 78.4, metricId: "room-temperature" }],
				}}
			/>,
		);
		expect(
			Array.from(container.querySelectorAll(":scope > div > dl > div > dt")).map(
				(term) => term.textContent,
			),
		).toEqual(["Pinned", "Taken", "Tags", "Readings 1 item", "Comment"]);
		expect(screen.getByText("Metric")).toBeTruthy();
		expect(screen.getByText("room-temperature")).toBeTruthy();
		expect(screen.getByText("a and b")).toBeTruthy();
		expect(screen.getByText("No")).toBeTruthy();
		expect(screen.getByText("None")).toBeTruthy();
		expect(screen.queryByText("secret-slug")).toBeNull();
		expect(screen.queryByText("78.4")).toBeNull();
	});

	it("renders nothing when no field has a title", () => {
		const { container } = render(
			<JsonSchemaValues schema={{ type: "object" }} value={{ project: { name: "Draft" } }} />,
		);
		expect(container.textContent).toBe("");
	});

	it("nests groups under their label and starts deep groups collapsed until expanded", () => {
		const step = { type: "object", properties: { minutes: { type: "number", title: "Minutes" } } };
		const task = {
			type: "object",
			properties: {
				name: { title: "Name", type: "string" },
				steps: { items: step, type: "array", title: "Steps" },
			},
		};
		render(
			<JsonSchemaValues
				value={{ project: { tasks: [{ name: "Draft", steps: [{ minutes: 5 }, { minutes: 3 }] }] } }}
				schema={{
					type: "object",
					properties: {
						project: {
							type: "object",
							title: "Project",
							properties: { tasks: { items: task, type: "array", title: "Tasks" } },
						},
					},
				}}
			/>,
		);
		const project = screen.getByRole("button", { name: "Project 1 field" });
		const tasks = screen.getByRole("button", { name: "Tasks 1 item" });
		const item = screen.getByRole("button", { name: "Item 1 2 fields" });
		expect([project, tasks].map((group) => group.getAttribute("aria-expanded"))).toEqual([
			"true",
			"true",
		]);
		expect(item.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByText("Draft")).toBeNull();

		fireEvent.click(item);
		expect(screen.getByText("Draft")).toBeTruthy();
		expect(
			screen.getByRole("button", { name: "Steps 2 items" }).getAttribute("aria-expanded"),
		).toBe("false");

		fireEvent.click(project);
		expect(screen.queryByRole("button", { name: "Tasks 1 item" })).toBeNull();
	});
});
