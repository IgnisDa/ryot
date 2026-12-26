import { describe, expect } from "bun:test";

import type { Text } from "@ryot-io/i18n/text";
import { testText } from "@ryot-io/kernel-messages/testing";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { Form, useAppForm } from "./form";
import { render } from "./i18n.test-support";

const required = ({ value }: { readonly value: string }): Text | undefined =>
	value.trim() === "" ? testText("Enter a name") : undefined;

function PlantForm(props: {
	readonly until?: Promise<void>;
	readonly saved: Array<{ readonly name: string; readonly notes: string }>;
}) {
	const form = useAppForm({
		defaultValues: { name: "", notes: "" },
		onSubmit: ({ value }) => {
			props.saved.push(value);
			return props.until;
		},
	});
	return (
		<Form form={form} label={testText("New plant")}>
			<form.Field name="name" validators={[{ run: required, triggers: ["change", "blur"] }]}>
				{(field) => <field.TextField label={testText("Name")} />}
			</form.Field>
			<form.Field name="notes">
				{(field) => <field.TextArea optional label={testText("Notes")} />}
			</form.Field>
			<form.SubmitButton>{testText("Save")}</form.SubmitButton>
		</Form>
	);
}

describe("Form", () => {
	it.live(
		"keeps errors hidden until the field blurs, then submits valid values on Enter",
		() =>
			Effect.gen(function* () {
				const saved: Array<{ readonly name: string; readonly notes: string }> = [];
				render(<PlantForm saved={saved} />);
				const name = screen.getByRole("textbox", { name: "Name" });

				fireEvent.change(name, { target: { value: " " } });
				expect(screen.queryByText("Enter a name")).toBeNull();
				fireEvent.blur(name);
				yield* Effect.promise(() => waitFor(() => screen.getByText("Enter a name")));
				expect(name.getAttribute("aria-invalid")).toBe("true");

				fireEvent.change(name, { target: { value: "Fern" } });
				fireEvent.change(screen.getByRole("textbox", { name: /^Notes/ }), {
					target: { value: "North window" },
				});
				fireEvent.keyDown(name, { key: "Enter" });

				yield* Effect.promise(() =>
					waitFor(() => expect(saved).toEqual([{ name: "Fern", notes: "North window" }])),
				);
			}),
		testTimeout,
	);

	it.live(
		"shows every error after a submit attempt and keeps the submit button off while invalid",
		() =>
			Effect.gen(function* () {
				const saved: Array<{ readonly name: string; readonly notes: string }> = [];
				render(<PlantForm saved={saved} />);

				fireEvent.click(screen.getByRole("button", { name: "Save" }));

				yield* Effect.promise(() => waitFor(() => screen.getByText("Enter a name")));
				expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
				expect(saved).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"saves once when Enter is pressed again before the save finishes",
		() =>
			Effect.gen(function* () {
				const saved: Array<{ readonly name: string; readonly notes: string }> = [];
				const finished = Promise.withResolvers<void>();
				render(<PlantForm saved={saved} until={finished.promise} />);
				const name = screen.getByRole("textbox", { name: "Name" });
				const save = screen.getByRole("button", { name: "Save" });
				fireEvent.change(name, { target: { value: "Fern" } });

				fireEvent.keyDown(name, { key: "Enter" });
				yield* Effect.promise(() => waitFor(() => expect(saved).toHaveLength(1)));
				fireEvent.keyDown(name, { key: "Enter" });
				finished.resolve();

				yield* Effect.promise(() =>
					waitFor(() => expect(save.hasAttribute("disabled")).toBe(false)),
				);
				expect(saved).toHaveLength(1);
			}),
		testTimeout,
	);
});
