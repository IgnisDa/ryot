import { describe, expect } from "bun:test";

import type { ValidationIssue } from "@ryot-io/contract/errors";
import type { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { managedAssetItemSchema } from "@ryot-io/contract/schema/core";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { useEffect } from "react";

import { render } from "../i18n.test-support";
import type { SchemaAssetUpload } from "./asset/upload";
import type { SchemaFileUpload } from "./file/upload";
import { SchemaForm, useSchemaForm } from "./form";
import { initialSchemaFormValues, type SchemaFormMode, type SchemaFormValues } from "./state";

const uploadNothing: SchemaFileUpload = () =>
	Promise.resolve({ kind: "uploaded", token: "upload-token" });

const schema = {
	fields: {
		title: { type: "string", label: "Title", description: "Title", validation: { required: true } },
		archived: {
			type: "boolean",
			label: "Archived",
			defaultValue: false,
			description: "Include archived results",
		},
		region: {
			type: "enum",
			label: "Region",
			defaultValue: "us",
			description: "Region",
			choices: { kind: "static", values: [{ value: "us" }, { value: "uk" }] },
		},
	},
} satisfies PropertySchema;

const visibilitySchema = {
	rules: [
		{
			path: ["secret"],
			kind: "visibility",
			visibility: { hidden: true },
			when: { value: true, operator: "neq", path: ["advanced"] },
		},
	],
	fields: {
		secret: { type: "string", label: "Secret", description: "Secret value" },
		advanced: {
			type: "boolean",
			label: "Advanced",
			defaultValue: false,
			description: "Show advanced options",
		},
	},
} satisfies PropertySchema;

const immutableSchema = {
	fields: {
		name: { label: "Name", type: "string", description: "Name" },
		kind: {
			type: "enum",
			label: "Kind",
			immutable: true,
			description: "Kind",
			choices: { kind: "static", values: [{ value: "count" }, { value: "duration" }] },
		},
	},
} satisfies PropertySchema;

const credentialsSchema = {
	fields: {
		baseUrl: {
			type: "string",
			label: "Base URL",
			description: "Base URL",
			validation: { required: true },
		},
		apiKey: {
			secret: true,
			type: "string",
			label: "API key",
			description: "API key",
			validation: { required: true },
		},
	},
} satisfies PropertySchema;

const listSchema = {
	fields: {
		sites: {
			type: "array",
			label: "Sites",
			validation: { maxItems: 2 },
			description: "Ignored sites",
			items: { label: "Site", type: "string", description: "Hostname" },
		},
	},
} satisfies PropertySchema;

const timezoneSchema = {
	fields: {
		timezone: {
			type: "string",
			label: "Timezone",
			description: "Timezone",
			format: { kind: "timezone" },
			defaultValue: "Asia/Calcutta",
		},
	},
} satisfies PropertySchema;

const dateSchema = {
	fields: {
		startAt: { type: "datetime", label: "Start at", description: "Start at" },
		startDate: { type: "date", label: "Start date", description: "Start date" },
	},
} satisfies PropertySchema;

const renderAsset = (asset: AssetLocator) => (
	<span>{asset.type === "remote" ? asset.url : asset.key}</span>
);

const uploadAsset: SchemaAssetUpload = () =>
	Promise.resolve({ kind: "uploaded", asset: { type: "local", key: "images/new.png" } });

function SchemaFormHarness(props: {
	assets?: boolean;
	timeZone?: string;
	mode?: SchemaFormMode;
	schema?: PropertySchema;
	stored?: SchemaFormValues;
	onSubmit: (values: SchemaFormValues) => void;
	validationIssues?: readonly ValidationIssue[];
}) {
	const selectedSchema = props.schema ?? schema;
	const form = useSchemaForm({
		onSubmit: props.onSubmit,
		schemas: [selectedSchema],
		...(props.mode === undefined ? {} : { mode: props.mode }),
	});
	useEffect(
		() =>
			form.reset({ fields: initialSchemaFormValues(selectedSchema, props.timeZone, props.stored) }),
		[form, selectedSchema, props.timeZone, props.stored],
	);
	return (
		<>
			<SchemaForm
				form={form}
				validationIssues={props.validationIssues ?? []}
				{...(props.timeZone === undefined ? {} : { timeZone: props.timeZone })}
				schema={selectedSchema}
				uploadFile={uploadNothing}
				onChange={() => undefined}
				{...(props.mode === undefined ? {} : { mode: props.mode })}
				{...(props.assets === true ? { uploadAsset, renderAsset } : {})}
			/>
			<button type="button" onClick={() => void form.handleSubmit()}>
				Search
			</button>
		</>
	);
}

describe("SchemaForm", () => {
	it.live(
		"keeps schema keys literal rather than interpreting dots or brackets as form paths",
		() =>
			Effect.gen(function* () {
				const literalKeys: PropertySchema = {
					fields: {
						"title.name": { label: "Title", type: "string", description: "Title" },
						"ids[0]": { type: "string", label: "Identifier", description: "Identifier" },
					},
				};
				const submitted: SchemaFormValues[] = [];
				render(
					<SchemaFormHarness schema={literalKeys} onSubmit={(values) => submitted.push(values)} />,
				);
				fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Literal" } });
				fireEvent.change(screen.getByLabelText("Identifier"), { target: { value: "a" } });
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(submitted).toEqual([{ "ids[0]": "a", "title.name": "Literal" }])),
				);
			}),
		testTimeout,
	);
	it.live(
		"gives a multiline string a box that takes several lines",
		() =>
			Effect.gen(function* () {
				const prose: PropertySchema = {
					fields: {
						summary: {
							type: "string",
							label: "Summary",
							description: "Summary",
							format: { kind: "multiline" },
						},
					},
				};
				const submitted: SchemaFormValues[] = [];
				render(<SchemaFormHarness schema={prose} onSubmit={(values) => submitted.push(values)} />);
				const summary = screen.getByLabelText("Summary");
				expect(summary.tagName).toBe("TEXTAREA");
				fireEvent.change(summary, { target: { value: "One\nTwo" } });
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(submitted).toEqual([{ summary: "One\nTwo" }])),
				);
			}),
		testTimeout,
	);
	it.live(
		"hides a secret number like secret text and still submits it",
		() =>
			Effect.gen(function* () {
				const pin: PropertySchema = {
					fields: {
						port: { label: "Port", type: "integer", description: "Port" },
						pin: { secret: true, label: "PIN", type: "integer", description: "PIN" },
					},
				};
				const submitted: SchemaFormValues[] = [];
				render(<SchemaFormHarness schema={pin} onSubmit={(values) => submitted.push(values)} />);
				const secret = screen.getByLabelText("PIN");
				expect(secret.getAttribute("type")).toBe("password");
				expect(secret.getAttribute("autocomplete")).toBe("off");
				expect(screen.getByLabelText("Port").getAttribute("type")).toBe("text");
				fireEvent.change(secret, { target: { value: "4821" } });
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(submitted).toMatchObject([{ pin: 4821 }])),
				);
			}),
		testTimeout,
	);
	it.live(
		"edits and reorders recursive object lists without replacing the surviving inputs",
		() =>
			Effect.gen(function* () {
				const nested: PropertySchema = {
					fields: {
						groups: {
							type: "array",
							label: "Groups",
							description: "Groups",
							items: {
								type: "object",
								label: "Group",
								description: "Group",
								properties: {
									name: {
										label: "Name",
										type: "string",
										description: "Name",
										validation: { required: true },
									},
									dates: {
										type: "array",
										label: "Dates",
										description: "Dates",
										items: { type: "date", label: "Date", description: "Date" },
									},
								},
							},
						},
					},
				};
				const submitted: SchemaFormValues[] = [];
				render(<SchemaFormHarness schema={nested} onSubmit={(values) => submitted.push(values)} />);
				fireEvent.click(screen.getByRole("button", { name: "Add Groups item" }));
				const first = screen.getByLabelText("Name");
				fireEvent.change(first, { target: { value: "First" } });
				fireEvent.click(screen.getByRole("button", { name: "Add Dates item" }));
				fireEvent.change(screen.getByLabelText("Dates item 1"), {
					target: { value: "2026-10-19" },
				});
				fireEvent.click(screen.getByRole("button", { name: "Add Groups item" }));
				const second = screen.getAllByLabelText("Name")[1];
				if (second === undefined) {
					throw new Error("Second group is missing");
				}
				fireEvent.change(second, { target: { value: "Second" } });
				fireEvent.click(screen.getByRole("button", { name: "Move Groups item 2 up" }));
				expect(screen.getAllByLabelText("Name")).toEqual([second, first]);
				fireEvent.click(screen.getByRole("button", { name: "Remove Groups item 2" }));
				expect(screen.getByLabelText("Name")).toBe(second);
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(submitted).toEqual([{ groups: [{ name: "Second" }] }])),
				);
			}),
		testTimeout,
	);

	it.live(
		"shows nested item errors beside their inputs and focuses the first invalid control",
		() =>
			Effect.gen(function* () {
				const nested: PropertySchema = {
					fields: {
						groups: {
							type: "array",
							label: "Groups",
							defaultValue: [{}],
							description: "Groups",
							items: {
								type: "object",
								label: "Group",
								description: "Group",
								properties: {
									name: {
										label: "Name",
										type: "string",
										description: "Name",
										validation: { required: true },
									},
								},
							},
						},
					},
				};
				render(<SchemaFormHarness schema={nested} onSubmit={() => undefined} />);
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				expect(yield* Effect.promise(() => screen.findByRole("alert"))).toHaveProperty(
					"textContent",
					"Name is required",
				);
				expect(document.activeElement).toBe(screen.getByLabelText("Name"));
			}),
		testTimeout,
	);

	it("adds nothing below assets that have no details to edit", () => {
		render(
			<SchemaFormHarness
				assets
				onSubmit={() => undefined}
				schema={{
					fields: {
						images: {
							type: "array",
							label: "Images",
							description: "Images",
							items: managedAssetItemSchema,
							defaultValue: [{ type: "local", key: "images/a.png" }],
						},
					},
				}}
			/>,
		);
		const list = screen.getByRole("list");
		expect(within(list).getByText("images/a.png")).toBeTruthy();
		expect(list.parentElement?.nextElementSibling).toBeNull();
	});

	it.live(
		"edits required asset metadata without changing the asset locator",
		() =>
			Effect.gen(function* () {
				const images: PropertySchema = {
					fields: {
						images: {
							type: "array",
							label: "Images",
							description: "Images",
							defaultValue: [{ type: "local", key: "images/a.png" }],
							items: {
								...managedAssetItemSchema,
								properties: {
									...managedAssetItemSchema.properties,
									purpose: {
										type: "enum",
										label: "Purpose",
										description: "Purpose",
										validation: { required: true },
										choices: {
											kind: "static",
											values: [{ value: "cover" }, { value: "backdrop" }],
										},
									},
								},
							},
						},
					},
				};
				const submitted: SchemaFormValues[] = [];
				render(
					<SchemaFormHarness
						assets
						schema={images}
						onSubmit={(values) => submitted.push(values)}
					/>,
				);
				const purpose = screen.getByRole("radiogroup", { name: "Purpose" });
				fireEvent.click(within(purpose).getByRole("radio", { name: "cover" }));
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(submitted).toEqual([
							{ images: [{ type: "local", purpose: "cover", key: "images/a.png" }] },
						]),
					),
				);
			}),
		testTimeout,
	);

	it("shows a text field hint as linked help text and keeps the description out of the form", () => {
		render(
			<SchemaFormHarness
				onSubmit={() => undefined}
				schema={{
					fields: {
						link: {
							type: "string",
							label: "Source link",
							hint: "Where this came from",
							description: "URL of the item's source",
						},
					},
				}}
			/>,
		);

		const input = screen.getByLabelText("Source link");
		const help = screen.getByText("Where this came from");
		expect(input.getAttribute("placeholder")).toBeNull();
		expect(input.closest("fieldset")?.getAttribute("aria-describedby")).toBe(help.id);
		expect(screen.queryByText("URL of the item's source")).toBeNull();
	});

	it.live(
		"marks required fields and shows validation errors only after a submit attempt",
		() =>
			Effect.gen(function* () {
				const submitted: SchemaFormValues[] = [];
				render(<SchemaFormHarness onSubmit={(values) => submitted.push(values)} />);

				const label = screen.getByText("Title *").closest("span");
				expect(label?.textContent).toBe("Title *");
				expect(screen.queryByRole("alert")).toBeNull();

				fireEvent.click(screen.getByRole("button", { name: "Search" }));

				const element = yield* Effect.promise(() => screen.findByRole("alert"));
				expect(element.textContent).toContain("Title is required");
				expect(submitted).toEqual([]);

				fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Sample" } });

				expect(screen.queryByRole("alert")).toBeNull();
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(submitted).toEqual([{ region: "us", archived: false, title: "Sample" }]),
					),
				);
			}),
		testTimeout,
	);

	it("recomputes visible fields from current form values", () => {
		render(<SchemaFormHarness schema={visibilitySchema} onSubmit={() => undefined} />);

		expect(screen.queryByLabelText("Secret")).toBeNull();

		fireEvent.click(screen.getByRole("switch", { name: "Advanced" }));
		expect(screen.getByLabelText("Secret")).toBeTruthy();

		fireEvent.click(screen.getByRole("switch", { name: "Advanced" }));
		expect(screen.queryByLabelText("Secret")).toBeNull();
	});

	it.live(
		"lets a blank required secret stand for the stored value when editing",
		() =>
			Effect.gen(function* () {
				const submitted: SchemaFormValues[] = [];
				render(
					<SchemaFormHarness
						mode="edit"
						schema={credentialsSchema}
						onSubmit={(values) => submitted.push(values)}
					/>,
				);

				expect(screen.getByText("Leave blank to keep the current value.")).toBeTruthy();

				fireEvent.change(screen.getByLabelText("Base URL"), {
					target: { value: "https://a.example" },
				});
				fireEvent.click(screen.getByRole("button", { name: "Search" }));

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(submitted).toEqual([{ apiKey: undefined, baseUrl: "https://a.example" }]),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"still demands a required secret when creating",
		() =>
			Effect.gen(function* () {
				const submitted: SchemaFormValues[] = [];
				render(
					<SchemaFormHarness
						schema={credentialsSchema}
						onSubmit={(values) => submitted.push(values)}
					/>,
				);

				expect(screen.queryByText("Leave blank to keep the current value.")).toBeNull();

				fireEvent.change(screen.getByLabelText("Base URL"), {
					target: { value: "https://a.example" },
				});
				fireEvent.click(screen.getByRole("button", { name: "Search" }));

				expect(yield* Effect.promise(() => screen.findByText("API key is required"))).toBeTruthy();
				expect(submitted).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"adds, edits and removes list rows within the declared bounds, and submits an emptied list",
		() =>
			Effect.gen(function* () {
				const submitted: SchemaFormValues[] = [];
				render(
					<SchemaFormHarness schema={listSchema} onSubmit={(values) => submitted.push(values)} />,
				);

				fireEvent.click(screen.getByRole("button", { name: "Add Sites item" }));
				fireEvent.change(screen.getByLabelText("Sites item 1"), { target: { value: "a.example" } });
				fireEvent.click(screen.getByRole("button", { name: "Add Sites item" }));
				fireEvent.change(screen.getByLabelText("Sites item 2"), { target: { value: "b.example" } });

				expect(
					screen.getByRole("button", { name: "Add Sites item" }).hasAttribute("disabled"),
				).toBe(true);

				fireEvent.click(screen.getByRole("button", { name: "Remove Sites item 1" }));
				fireEvent.click(screen.getByRole("button", { name: "Search" }));

				expect(screen.queryByLabelText("Sites item 2")).toBeNull();
				yield* Effect.promise(() =>
					waitFor(() => expect(submitted).toEqual([{ sites: ["b.example"] }])),
				);
			}),
		testTimeout,
	);

	it.live(
		"searches a long static enum and submits the selected value",
		() =>
			Effect.gen(function* () {
				const longEnumSchema: PropertySchema = {
					fields: {
						source: {
							type: "enum",
							label: "Source",
							defaultValue: "alpha",
							description: "Source",
							choices: {
								kind: "static",
								values: [
									"alpha",
									"beta",
									"gamma",
									"delta",
									"epsilon",
									"zeta",
									"eta",
									"theta",
									"iota",
								].map((value) => ({ value })),
							},
						},
					},
				};
				const submitted: SchemaFormValues[] = [];
				render(
					<SchemaFormHarness
						schema={longEnumSchema}
						onSubmit={(values) => submitted.push(values)}
					/>,
				);
				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("combobox", { name: "Source: alpha" })),
				);
				fireEvent.change(screen.getByRole("combobox", { name: "Search Source" }), {
					target: { value: "iot" },
				});
				yield* Effect.promise(() =>
					waitFor(() => expect(screen.queryByRole("option", { name: "beta" })).toBeNull()),
				);
				fireEvent.click(screen.getByRole("option", { name: "iota" }));
				expect(screen.getByRole("combobox", { name: "Source: iota" })).toBeTruthy();
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() => waitFor(() => expect(submitted).toEqual([{ source: "iota" }])));
				fireEvent.click(screen.getByRole("button", { name: "Clear Source" }));
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(submitted).toEqual([{ source: "iota" }, { source: null }])),
				);
			}),
		testTimeout,
	);

	it.live(
		"renders a timezone as a searchable picker and stores the chosen zone",
		() =>
			Effect.gen(function* () {
				const submitted: SchemaFormValues[] = [];
				render(
					<SchemaFormHarness
						schema={timezoneSchema}
						onSubmit={(values) => submitted.push(values)}
					/>,
				);

				fireEvent.click(
					yield* Effect.promise(() =>
						screen.findByRole("combobox", { name: "Timezone: Asia/Calcutta" }),
					),
				);
				fireEvent.change(screen.getByRole("combobox", { name: "Search Timezone" }), {
					target: { value: "tokyo" },
				});
				yield* Effect.promise(() =>
					waitFor(() => expect(screen.queryByRole("option", { name: "Europe/Paris" })).toBeNull()),
				);
				fireEvent.click(screen.getByRole("option", { name: "Asia/Tokyo" }));
				fireEvent.click(screen.getByRole("button", { name: "Search" }));

				yield* Effect.promise(() =>
					waitFor(() => expect(submitted).toEqual([{ timezone: "Asia/Tokyo" }])),
				);
			}),
		testTimeout,
	);

	it.live(
		"requires a fold choice before submitting a schema datetime",
		() =>
			Effect.gen(function* () {
				const submitted: SchemaFormValues[] = [];
				render(
					<SchemaFormHarness
						schema={dateSchema}
						timeZone="America/New_York"
						onSubmit={(values) => submitted.push(values)}
					/>,
				);
				fireEvent.change(screen.getByLabelText("Start at"), {
					target: { value: "2026-11-01T01:30:37.456" },
				});
				expect(
					screen.getByText("This local time occurs twice. Choose an occurrence."),
				).toBeTruthy();
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							screen.getByLabelText("Start at").closest('[data-invalid="true"]'),
						).not.toBeNull(),
					),
				);
				expect(submitted).toEqual([]);
				fireEvent.click(
					screen.getByRole("combobox", { name: "Start at occurrence: Choose an occurrence" }),
				);
				const second = screen.getByRole("option", { name: "Second occurrence (UTC-05:00)" });
				fireEvent.pointerDown(second, { pointerType: "mouse" });
				fireEvent.click(second);
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(submitted).toEqual([{ startAt: "2026-11-01T06:30:37.456Z" }])),
				);
			}),
		testTimeout,
	);
	it.live(
		"preserves stored schema datetime precision and rejects a DST gap edit",
		() =>
			Effect.gen(function* () {
				const submitted: SchemaFormValues[] = [];
				render(
					<SchemaFormHarness
						schema={dateSchema}
						timeZone="America/New_York"
						onSubmit={(values) => submitted.push(values)}
						stored={{ startAt: "2026-11-01T06:30:37.456Z" }}
					/>,
				);
				expect(screen.getByLabelText("Start at").getAttribute("value")).toBe(
					"2026-11-01T01:30:37.456",
				);
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(submitted).toEqual([{ startAt: "2026-11-01T06:30:37.456Z" }])),
				);
				fireEvent.change(screen.getByLabelText("Start at"), {
					target: { value: "2026-03-08T02:30" },
				});
				expect(
					screen.getByText("This local date and time doesn't exist. Choose another time."),
				).toBeTruthy();
				fireEvent.click(screen.getByRole("button", { name: "Search" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							screen.getByLabelText("Start at").closest('[data-invalid="true"]'),
						).not.toBeNull(),
					),
				);
				expect(submitted).toHaveLength(1);
			}),
		testTimeout,
	);

	it("disables an immutable field with an explanation when editing but not when creating", () => {
		const { unmount } = render(
			<SchemaFormHarness mode="edit" schema={immutableSchema} onSubmit={() => undefined} />,
		);

		expect(screen.getByRole("radio", { name: "count" }).closest("fieldset")?.disabled).toBe(true);
		expect(screen.getByLabelText("Name").closest("fieldset")?.disabled).toBe(false);
		expect(screen.getByText("Can't be changed after creation")).toBeTruthy();
		unmount();

		render(<SchemaFormHarness schema={immutableSchema} onSubmit={() => undefined} />);

		expect(screen.getByRole("radio", { name: "count" }).closest("fieldset")?.disabled).toBe(false);
		expect(screen.queryByText("Can't be changed after creation")).toBeNull();
	});
});

it.live(
	"offers a switch only its two states, and submits an untouched required one as off",
	() =>
		Effect.gen(function* () {
			const submitted: SchemaFormValues[] = [];
			render(
				<SchemaFormHarness
					onSubmit={(values) => submitted.push(values)}
					schema={{
						fields: {
							archived: {
								type: "boolean",
								label: "Archived",
								defaultValue: true,
								description: "Archived",
							},
							shared: {
								type: "boolean",
								label: "Shared",
								description: "Shared",
								validation: { required: true },
							},
						},
					}}
				/>,
			);
			expect(screen.getByRole("switch", { name: "Shared" })).toBeTruthy();
			expect(screen.queryByRole("button", { name: /^Clear/ })).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Search" }));
			yield* Effect.promise(() =>
				waitFor(() => expect(submitted).toEqual([{ shared: false, archived: true }])),
			);
		}),
	testTimeout,
);

it("describes a boolean switch with its field's issue", () => {
	render(
		<SchemaFormHarness
			onSubmit={() => {}}
			validationIssues={[{ path: ["archived"], issue: "invalid-value" }]}
		/>,
	);
	const archived = screen.getByRole("switch", { name: "Archived" });
	const describedBy = archived.getAttribute("aria-describedby");
	assert(describedBy !== null);
	expect(document.getElementById(describedBy)?.textContent).toBe("Enter a valid value.");
	expect(screen.getByRole("alert").textContent).toBe("Enter a valid value.");
});
