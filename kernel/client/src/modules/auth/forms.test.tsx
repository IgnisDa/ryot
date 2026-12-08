import { describe, expect } from "bun:test";

import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import type { AuthMode, TwoFactorMethod } from "#/modules/auth/flow";
import type { CredentialsValues } from "#/modules/auth/form-values";
import { CredentialsForm, TwoFactorForm } from "#/modules/auth/forms";
import { testI18nWrapper } from "#/modules/i18n/provider.test-support";

const MODE_SWITCHER = { name: "Authentication mode" };

const modeSwitcher = () => within(screen.getByRole("group", MODE_SWITCHER));

const submitButton = () => {
	const button = screen
		.getAllByRole<HTMLButtonElement>("button")
		.find((candidate) => candidate.type === "submit");
	if (!button) {
		throw new Error("Missing submit button");
	}
	return button;
};

function renderCredentialsForm(overrides?: {
	mode?: AuthMode;
	disabled?: boolean;
	submitError?: Message;
	signupAllowed?: boolean;
}) {
	const modeChanges: AuthMode[] = [];
	const submissions: CredentialsValues[] = [];
	const onModeChange = (mode: AuthMode) => modeChanges.push(mode);
	const onSubmit = (values: CredentialsValues) => {
		submissions.push(values);
		return Effect.succeed(overrides?.submitError);
	};
	const props = {
		onSubmit,
		onModeChange,
		mode: overrides?.mode ?? "login",
		disabled: overrides?.disabled ?? false,
		signupAllowed: overrides?.signupAllowed ?? true,
	};
	const view = render(<CredentialsForm {...props} />, { wrapper: testI18nWrapper() });

	return { view, props, modeChanges, submissions, user: userEvent.setup() };
}

function renderTwoFactorForm(overrides?: {
	submitError?: Message;
	method?: TwoFactorMethod;
	methods?: readonly TwoFactorMethod[];
}) {
	const backRequests: true[] = [];
	const submissions: string[] = [];
	const methodChanges: TwoFactorMethod[] = [];
	const onBack = () => backRequests.push(true);
	const onMethodChange = (method: TwoFactorMethod) => methodChanges.push(method);
	const onSubmit = (code: string) => {
		submissions.push(code);
		return Effect.succeed(overrides?.submitError);
	};
	const props = {
		onBack,
		onSubmit,
		onMethodChange,
		method: overrides?.method ?? "totp",
		methods: overrides?.methods ?? (["totp", "backupCode"] as const),
	};
	const view = render(<TwoFactorForm {...props} />, { wrapper: testI18nWrapper() });

	return { view, props, submissions, backRequests, methodChanges, user: userEvent.setup() };
}

describe("credentials form", () => {
	it("shows the mode switcher only when signup is allowed", () => {
		const { view } = renderCredentialsForm({ signupAllowed: false });

		expect(screen.queryByRole("group", MODE_SWITCHER)).toBeNull();

		view.rerender(
			<CredentialsForm
				mode="login"
				signupAllowed
				disabled={false}
				onModeChange={() => undefined}
				onSubmit={() => Effect.undefined}
			/>,
		);

		const switcher = modeSwitcher();
		expect(switcher.getByRole("button", { name: "Sign in" }).getAttribute("aria-pressed")).toBe(
			"true",
		);
		expect(switcher.getByRole("button", { name: "Sign up" }).getAttribute("aria-pressed")).toBe(
			"false",
		);
	});

	it.live(
		"keeps the email and clears the password when switching to signup",
		() =>
			Effect.gen(function* () {
				const { user, modeChanges } = renderCredentialsForm();
				const email = screen.getByLabelText<HTMLInputElement>("Email address");
				const password = screen.getByLabelText<HTMLInputElement>("Password");

				yield* Effect.promise(() => user.type(email, "user@example.com"));
				yield* Effect.promise(() => user.type(password, "Sup3rSecret"));
				yield* Effect.promise(() =>
					user.click(modeSwitcher().getByRole("button", { name: "Sign up" })),
				);

				expect(modeChanges).toEqual(["signup"]);
				expect(email.value).toBe("user@example.com");
				expect(password.value).toBe("");
			}),
		testTimeout,
	);

	it.live(
		"moves focus to the password field when Enter is pressed in the email field",
		() =>
			Effect.gen(function* () {
				const { user, submissions } = renderCredentialsForm();

				yield* Effect.promise(() =>
					user.type(screen.getByLabelText("Email address"), "user@example.com{Enter}"),
				);

				expect(document.activeElement).toBe(screen.getByLabelText("Password"));
				expect(submissions).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"submits normalized credentials once",
		() =>
			Effect.gen(function* () {
				const { user, submissions } = renderCredentialsForm();

				yield* Effect.promise(() =>
					user.type(screen.getByLabelText("Email address"), "  USER@Example.COM  "),
				);
				yield* Effect.promise(() => user.type(screen.getByLabelText("Password"), "Sup3rSecret"));
				yield* Effect.promise(() => user.click(submitButton()));

				expect(submissions).toEqual([{ password: "Sup3rSecret", email: "user@example.com" }]);
			}),
		testTimeout,
	);

	it.live(
		"shows a submission error until the password changes",
		() =>
			Effect.gen(function* () {
				const { user } = renderCredentialsForm({
					submitError: kernelMessage("client.auth.hosted.sign-in-failed"),
				});

				yield* Effect.promise(() =>
					user.type(screen.getByLabelText("Email address"), "user@example.com"),
				);
				yield* Effect.promise(() => user.type(screen.getByLabelText("Password"), "Sup3rSecret"));
				yield* Effect.promise(() => user.click(submitButton()));

				expect(screen.getByRole("alert").textContent).toBe("Couldn't sign in. Try again.");

				yield* Effect.promise(() => user.type(screen.getByLabelText("Password"), "!"));

				expect(screen.queryByRole("alert")).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"blocks submission while a blurred field is invalid",
		() =>
			Effect.gen(function* () {
				const { user } = renderCredentialsForm();

				yield* Effect.promise(() =>
					user.type(screen.getByLabelText("Email address"), "not-an-email"),
				);
				yield* Effect.promise(() => user.tab());

				expect(screen.getByText("Enter a valid email address.").getAttribute("role")).toBe("alert");
				expect(submitButton().disabled).toBe(true);

				yield* Effect.promise(() => user.type(screen.getByLabelText("Password"), "short"));
				yield* Effect.promise(() => user.tab());

				expect(
					screen.getByText("Password must be at least 8 characters.").getAttribute("role"),
				).toBe("alert");
				expect(submitButton().disabled).toBe(true);
			}),
		testTimeout,
	);

	it("disables every input and mode button when disabled", () => {
		renderCredentialsForm({ disabled: true });
		const switcher = modeSwitcher();

		expect(screen.getByLabelText<HTMLInputElement>("Email address").disabled).toBe(true);
		expect(screen.getByLabelText<HTMLInputElement>("Password").disabled).toBe(true);
		expect(switcher.getByRole<HTMLButtonElement>("button", { name: "Sign in" }).disabled).toBe(
			true,
		);
		expect(switcher.getByRole<HTMLButtonElement>("button", { name: "Sign up" }).disabled).toBe(
			true,
		);
	});
});

describe("two-factor form", () => {
	it("renders the field for the selected method", () => {
		const { view } = renderTwoFactorForm();
		const totp = screen.getByLabelText("Authenticator code");

		expect(totp.getAttribute("maxlength")).toBe("6");
		expect(totp.getAttribute("inputmode")).toBe("numeric");

		view.rerender(
			<TwoFactorForm
				method="backupCode"
				onBack={() => undefined}
				methods={["totp", "backupCode"]}
				onMethodChange={() => undefined}
				onSubmit={() => Effect.undefined}
			/>,
		);

		const backupCode = screen.getByLabelText("Backup code");
		expect(backupCode.getAttribute("maxlength")).toBeNull();
		expect(backupCode.getAttribute("inputmode")).toBe("text");
	});

	it.live(
		"offers a method switch only when more than one method exists",
		() =>
			Effect.gen(function* () {
				const single = renderTwoFactorForm({ methods: ["totp"] });

				expect(screen.queryByRole("button", { name: "Use a backup code" })).toBeNull();

				single.view.unmount();
				const { user, methodChanges } = renderTwoFactorForm();
				yield* Effect.promise(() =>
					user.click(screen.getByRole("button", { name: "Use a backup code" })),
				);

				expect(methodChanges).toEqual(["backupCode"]);
			}),
		testTimeout,
	);

	it.live(
		"submits the trimmed code",
		() =>
			Effect.gen(function* () {
				const { user, submissions } = renderTwoFactorForm({ method: "backupCode" });

				yield* Effect.promise(() => user.type(screen.getByLabelText("Backup code"), " 123456 "));
				yield* Effect.promise(() => user.click(screen.getByRole("button", { name: "Verify" })));

				expect(submissions).toEqual(["123456"]);
			}),
		testTimeout,
	);

	it.live(
		"shows a submission error and clears the code",
		() =>
			Effect.gen(function* () {
				const { user } = renderTwoFactorForm({
					submitError: kernelMessage("client.auth.hosted.code-verify-failed"),
				});

				yield* Effect.promise(() =>
					user.type(screen.getByLabelText("Authenticator code"), "123456"),
				);
				yield* Effect.promise(() => user.click(screen.getByRole("button", { name: "Verify" })));

				expect(screen.getByRole("alert").textContent).toBe("Couldn't verify that code. Try again.");
				expect(screen.getByLabelText<HTMLInputElement>("Authenticator code").value).toBe("");
			}),
		testTimeout,
	);

	it.live(
		"returns to sign in",
		() =>
			Effect.gen(function* () {
				const { user, backRequests } = renderTwoFactorForm();

				yield* Effect.promise(() =>
					user.click(screen.getByRole("button", { name: "Back to sign in" })),
				);

				expect(backRequests).toEqual([true]);
			}),
		testTimeout,
	);
});
