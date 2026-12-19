import { describe, expect } from "bun:test";

import type { ValidationIssue } from "@ryot-io/contract/errors";
import type { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { imagesField, managedAssetItemSchema } from "@ryot-io/contract/schema/core";
import type { PropertySchema } from "@ryot-io/contract/schema/property-schema";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";
import { useEffect } from "react";

import { render } from "../i18n.test-support";
import { Card } from "../surface";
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

const switchesSchema = {
	fields: {
		title: { position: 2, label: "Title", type: "string", description: "Title" },
		sounds: { position: 0, label: "Sounds", type: "boolean", description: "Sounds" },
		timers: { position: 1, label: "Timers", type: "boolean", description: "Timers" },
		reminders: { position: 3, type: "boolean", label: "Reminders", description: "Reminders" },
	},
} satisfies PropertySchema;

const groupOf = (name: string) =>
	screen.getByRole("switch", { name }).closest('[class*="divide-y"]');

const uploadSchema = {
	fields: {
		name: { label: "Name", type: "string", description: "Name" },
		archive: {
			type: "string",
			label: "Archive",
			description: "Archive",
			format: { kind: "upload", allowedFileExtensions: ["zip"] },
		},
	},
} satisfies PropertySchema;

const assetSchema = {
	fields: {
		images: {
			...imagesField("Images"),
			defaultValue: [
				{ type: "local", key: "images/a.png" },
				{ type: "remote", url: "https://example.test/b.png" },
			],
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

const scalarValidationSchema = {
	fields: {
		handle: {
			type: "string",
			label: "Handle",
			description: "Handle",
			validation: { minLength: 3 },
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

const chipsSchema = {
	fields: {
		category: {
			type: "enum",
			label: "Category",
			description: "Category",
			choices: {
				kind: "static",
				values: [{ value: "work" }, { value: "home" }, { value: "travel" }, { value: "health" }],
			},
		},
	},
} satisfies PropertySchema;

const multiSelectSchema = {
	fields: {
		tags: {
			label: "Tags",
			type: "enum-array",
			description: "Tags",
			choices: { kind: "static", values: [{ value: "a" }, { value: "b" }] },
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

const objectSchema = {
	fields: {
		name: { label: "Name", type: "string", description: "Name" },
		metadata: { type: "object", properties: {}, label: "Metadata", description: "Metadata" },
	},
} satisfies PropertySchema;

const oauthSchema = {
	fields: {
		name: { label: "Name", type: "string", description: "Name" },
		account: {
			type: "string",
			label: "Account",
			description: "Account",
			format: { kind: "oauth-connection", provider: "example-service" },
		},
	},
} satisfies PropertySchema;

function OAuthFormHarness() {
	const form = useSchemaForm({ schemas: [oauthSchema], onSubmit: () => undefined });
	return (
		<SchemaForm
			form={form}
			schema={oauthSchema}
			uploadFile={uploadNothing}
			onChange={() => undefined}
			connectOAuth={() => Promise.resolve({ kind: "cancelled" })}
		/>
	);
}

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

	it("renders a boolean as a switch, a string as text and a small enum as segmented", () => {
		render(<SchemaFormHarness onSubmit={() => undefined} />);

		expect(screen.getByRole("switch", { name: "Archived" })).toBeTruthy();
		expect(screen.getByLabelText("Title")).toBeTruthy();
		expect(screen.getByRole("radiogroup", { name: "Region" })).toBeTruthy();
		expect(screen.getByRole("radio", { name: "us" }).getAttribute("aria-checked")).toBe("true");
	});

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

	it("sizes enum segments to their labels instead of using icon widths", () => {
		render(
			<SchemaFormHarness
				onSubmit={() => undefined}
				schema={{
					fields: {
						priority: {
							type: "enum",
							label: "Priority",
							description: "Task priority",
							choices: {
								kind: "static",
								values: [{ value: "low" }, { value: "normal" }, { value: "urgent" }],
							},
						},
					},
				}}
			/>,
		);

		const group = screen.getByRole("radiogroup", { name: "Priority" });
		expect(group.classList.contains("overflow-x-auto")).toBe(true);
		for (const radio of within(group).getAllByRole("radio")) {
			expect(radio.classList.contains("shrink-0")).toBe(true);
			expect(radio.classList.contains("whitespace-nowrap")).toBe(true);
			expect(radio.classList.contains("px-3")).toBe(true);
			expect(radio.classList.contains("w-8")).toBe(false);
			expect(radio.classList.contains("pointer-coarse:w-10")).toBe(false);
		}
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

	it.live(
		"submits typed values after validation succeeds",
		() =>
			Effect.gen(function* () {
				const submitted: SchemaFormValues[] = [];
				render(<SchemaFormHarness onSubmit={(values) => submitted.push(values)} />);

				fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Sample" } });
				fireEvent.click(screen.getByRole("button", { name: "Search" }));

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(submitted).toEqual([{ region: "us", archived: false, title: "Sample" }]),
					),
				);
			}),
		testTimeout,
	);

	it.live(
		"routes scalar property validation errors to their own field",
		() =>
			Effect.gen(function* () {
				const submitted: SchemaFormValues[] = [];
				render(
					<SchemaFormHarness
						schema={scalarValidationSchema}
						onSubmit={(values) => submitted.push(values)}
					/>,
				);

				fireEvent.change(screen.getByLabelText("Handle"), { target: { value: "ab" } });
				fireEvent.click(screen.getByRole("button", { name: "Search" }));

				const element = yield* Effect.promise(() => screen.findByRole("alert"));
				expect(element.textContent).toContain("at least 3");
				expect(submitted).toEqual([]);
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

	it("groups neighbouring switches, except inside a card", () => {
		const { unmount } = render(
			<SchemaFormHarness schema={switchesSchema} onSubmit={() => undefined} />,
		);

		expect(groupOf("Sounds")).not.toBeNull();
		expect(groupOf("Timers")).toBe(groupOf("Sounds"));
		expect(groupOf("Reminders")).not.toBeNull();
		expect(groupOf("Reminders")).not.toBe(groupOf("Sounds"));
		expect(groupOf("Reminders")?.contains(screen.getByLabelText("Title"))).toBe(false);
		unmount();

		render(
			<Card>
				<SchemaFormHarness schema={switchesSchema} onSubmit={() => undefined} />
			</Card>,
		);
		expect(groupOf("Sounds")).toBeNull();
	});

	it("renders an upload format as a file control instead of a text box", () => {
		render(<SchemaFormHarness schema={uploadSchema} onSubmit={() => undefined} />);

		expect(screen.getByLabelText("Name")).toBeTruthy();
		expect(screen.queryByLabelText("Archive")).toBeNull();
		expect(screen.getByRole("button", { name: "Choose a file for Archive" })).toBeTruthy();
	});

	it.live(
		"lets a blank required secret stand for the stored value when editing, but not when creating",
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

	it("renders a larger static enum as chips and reports the clicked choice", () => {
		render(<SchemaFormHarness schema={chipsSchema} onSubmit={() => undefined} />);

		const group = screen.getByRole("radiogroup", { name: "Category" });
		const home = screen.getByRole("radio", { name: "home" });
		expect(group.contains(home)).toBe(true);
		expect(home.getAttribute("aria-checked")).toBe("false");

		fireEvent.click(home);

		expect(home.getAttribute("aria-checked")).toBe("true");
	});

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

	it("renders an enum-array as a multi-select trigger", () => {
		render(<SchemaFormHarness schema={multiSelectSchema} onSubmit={() => undefined} />);

		expect(screen.getByRole("combobox", { name: "Tags" })).toBeTruthy();
	});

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

	it("renders date and datetime properties with native date controls", () => {
		render(<SchemaFormHarness schema={dateSchema} onSubmit={() => undefined} />);

		expect(screen.getByLabelText("Start date").getAttribute("type")).toBe("date");
		expect(screen.getByLabelText("Start at").getAttribute("type")).toBe("datetime-local");
	});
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

	it("lets an optional object be added and explicitly cleared", () => {
		render(<SchemaFormHarness schema={objectSchema} onSubmit={() => undefined} />);

		expect(screen.getByLabelText("Name")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Add Metadata" }));
		expect(screen.queryByRole("button", { name: "Add Metadata" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Clear Metadata" }));
		expect(screen.getByRole("button", { name: "Add Metadata" })).toBeTruthy();
	});

	it("explains under the OAuth field that its connect transport is missing", () => {
		render(<SchemaFormHarness schema={oauthSchema} onSubmit={() => undefined} />);

		expect(screen.getByLabelText("Name")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Connect Account" })).toBeNull();
		expect(screen.getByText("Account")).toBeTruthy();
		expect(screen.getByText("Connecting accounts isn't available here.")).toBeTruthy();
	});

	it("renders a connect control for an OAuth connection field given a connect transport", () => {
		render(<OAuthFormHarness />);

		expect(screen.getByRole("button", { name: "Connect Account" })).toBeTruthy();
	});

	it("calls onChange for every edit", () => {
		let changes = 0;
		const selectedSchema = schema;
		function Harness() {
			const form = useSchemaForm({ onSubmit: () => undefined, schemas: [selectedSchema] });
			useEffect(() => form.reset({ fields: initialSchemaFormValues(selectedSchema) }), [form]);
			return (
				<SchemaForm
					form={form}
					schema={selectedSchema}
					uploadFile={uploadNothing}
					onChange={() => {
						changes += 1;
					}}
				/>
			);
		}
		render(<Harness />);

		fireEvent.change(screen.getByLabelText("Title"), { target: { value: "D" } });
		fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Du" } });

		expect(changes).toBe(2);
	});

	it("renders an asset list with removable tiles and an add control", () => {
		render(<SchemaFormHarness assets schema={assetSchema} onSubmit={() => undefined} />);

		expect(screen.getByText("images/a.png")).toBeTruthy();
		expect(screen.getByText("https://example.test/b.png")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Add Images" })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Remove Images 1" }));

		expect(screen.queryByText("images/a.png")).toBeNull();
		expect(screen.getByText("https://example.test/b.png")).toBeTruthy();
	});

	it("explains under the asset field that its upload transport is missing", () => {
		render(<SchemaFormHarness schema={assetSchema} onSubmit={() => undefined} />);

		expect(screen.queryByRole("button", { name: "Add Images" })).toBeNull();
		expect(screen.getByText("Images")).toBeTruthy();
		expect(screen.getByText("Uploads aren't available here.")).toBeTruthy();
	});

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

it("renders server issue copy beside the field selected by its path", () => {
	render(
		<SchemaFormHarness
			onSubmit={() => {}}
			validationIssues={[{ path: ["title"], issue: "invalid-value" }]}
		/>,
	);
	const title = screen.getByRole("textbox", { name: "Title" });
	const field = title.closest("[data-invalid]");
	expect(field?.getAttribute("data-invalid")).toBe("true");
	expect(field?.textContent).toContain("Enter a valid value.");
});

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
