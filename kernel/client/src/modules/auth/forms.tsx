import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, FieldMessage, SegmentedControl } from "@ryot-io/plugin-ui-sdk";
import { useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { Effect } from "effect";
import { useRef } from "react";

import type { AuthMode, TwoFactorMethod } from "#/modules/auth/flow";
import { AuthForm, AuthTextField, useAuthSubmission } from "#/modules/auth/form-fields";
import {
	type CredentialsValues,
	normalizeCredentials,
	passwordHint,
	validateEmail,
	validateNewPassword,
} from "#/modules/auth/form-values";

const modeContent = {
	login: {
		action: kernelMessage("common.action.sign-in"),
		title: kernelMessage("client.auth.mode.login.title"),
		pending: kernelMessage("client.auth.mode.login.pending"),
	},
	signup: {
		title: kernelMessage("client.auth.mode.signup.title"),
		action: kernelMessage("client.auth.mode.signup.action"),
		pending: kernelMessage("client.auth.mode.signup.pending"),
	},
} as const;

export function TwoFactorForm(props: {
	onBack: () => void;
	method: TwoFactorMethod;
	methods: readonly TwoFactorMethod[];
	onMethodChange: (method: TwoFactorMethod) => void;
	onSubmit: (code: string) => Effect.Effect<Message | undefined>;
}) {
	const t = useT();
	const { controller, serverError, setServerError } = useAuthSubmission();
	const usingBackupCode = props.method === "backupCode";
	const form = useAppForm({
		defaultValues: { code: "" },
		onSubmit: ({ value }) => {
			setServerError(undefined);
			return Effect.runPromiseExit(
				props.onSubmit(value.code.trim()).pipe(
					Effect.map((error) => {
						setServerError(error);
						if (error) {
							form.reset();
						}
						return undefined;
					}),
				),
				{ signal: controller.current.signal },
			);
		},
	});

	function changeMethod() {
		form.reset();
		setServerError(undefined);
		props.onMethodChange(usingBackupCode ? "totp" : "backupCode");
	}

	return (
		<div className="ui-stack">
			<div>
				<h1 id="auth-title" className="ui-heading">
					{t(kernelMessage("client.auth.two-factor.title"))}
				</h1>
				<p className="ui-subtitle">
					{t(
						usingBackupCode
							? kernelMessage("client.auth.two-factor.backup-prompt")
							: kernelMessage("client.auth.two-factor.totp-prompt"),
					)}
				</p>
			</div>
			<AuthForm onSubmit={() => void form.handleSubmit()}>
				<form.Field
					name="code"
					validators={[
						{
							runOnMount: true,
							triggers: ["change", "blur"],
							run: ({ value }) =>
								value.trim() === ""
									? t(kernelMessage("client.auth.two-factor.code-required"))
									: undefined,
						},
					]}
				>
					{(field) => (
						<AuthTextField
							autoFocus
							field={field}
							autoCapitalize="none"
							autoComplete="one-time-code"
							onEdit={() => setServerError(undefined)}
							maxLength={usingBackupCode ? undefined : 6}
							inputMode={usingBackupCode ? "text" : "numeric"}
							placeholder={usingBackupCode ? undefined : "000000"}
							label={t(
								usingBackupCode
									? kernelMessage("client.auth.two-factor.backup-code")
									: kernelMessage("client.auth.two-factor.authenticator-code"),
							)}
						/>
					)}
				</form.Field>
				{serverError && <FieldMessage>{t(serverError)}</FieldMessage>}
				<form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting] as const}>
					{([canSubmit, isSubmitting]) => (
						<>
							<Button width="full" type="submit" variant="primary" disabled={!canSubmit}>
								{t(
									isSubmitting
										? kernelMessage("client.auth.two-factor.verifying")
										: kernelMessage("client.auth.two-factor.verify"),
								)}
							</Button>
							{props.methods.length > 1 && (
								<Button
									type="button"
									variant="ghost"
									onClick={changeMethod}
									disabled={isSubmitting}
								>
									{t(
										usingBackupCode
											? kernelMessage("client.auth.two-factor.use-authenticator")
											: kernelMessage("client.auth.two-factor.use-backup"),
									)}
								</Button>
							)}
							<Button type="button" variant="ghost" onClick={props.onBack} disabled={isSubmitting}>
								{t(kernelMessage("client.auth.back-to-sign-in"))}
							</Button>
						</>
					)}
				</form.Subscribe>
			</AuthForm>
		</div>
	);
}

export function CredentialsForm(props: {
	mode: AuthMode;
	disabled: boolean;
	signupAllowed: boolean;
	passkeyAutofill?: boolean;
	onModeChange: (mode: AuthMode) => void;
	onSubmit: (values: CredentialsValues) => Effect.Effect<Message | undefined>;
}) {
	const t = useT();
	const passwordRef = useRef<HTMLInputElement>(null);
	const { controller, serverError, setServerError } = useAuthSubmission();
	const content = modeContent[props.mode];
	const form = useAppForm({
		defaultValues: { email: "", password: "" },
		onSubmit: ({ value }) => {
			setServerError(undefined);
			return Effect.runPromiseExit(
				props
					.onSubmit(normalizeCredentials(value))
					.pipe(Effect.map((submissionError) => setServerError(submissionError))),
				{ signal: controller.current.signal },
			);
		},
	});

	function changeMode(mode: AuthMode) {
		form.reset({ password: "", email: form.state.values.email });
		setServerError(undefined);
		props.onModeChange(mode);
	}

	return (
		<div className="ui-stack">
			<h1 id="auth-title" className="ui-heading">
				{t(content.title)}
			</h1>
			{props.signupAllowed && (
				<SegmentedControl
					fill
					value={props.mode}
					onChange={changeMode}
					label={t(kernelMessage("client.auth.mode.label"))}
					options={[
						{
							value: "login",
							disabled: props.disabled,
							label: t(kernelMessage("common.action.sign-in")),
							content: t(kernelMessage("common.action.sign-in")),
						},
						{
							value: "signup",
							disabled: props.disabled,
							label: t(kernelMessage("client.auth.mode.signup.tab")),
							content: t(kernelMessage("client.auth.mode.signup.tab")),
						},
					]}
				/>
			)}
			<AuthForm onSubmit={() => void form.handleSubmit()}>
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(isSubmitting) => (
						<>
							<form.Field
								name="email"
								validators={[
									{
										runOnMount: true,
										triggers: ["change", "blur"],
										run: ({ value }) => validateEmail(t, value),
									},
								]}
							>
								{(field) => (
									<AuthTextField
										autoFocus
										type="email"
										field={field}
										autoCapitalize="none"
										onEdit={() => setServerError(undefined)}
										disabled={props.disabled || isSubmitting}
										label={t(kernelMessage("client.auth.email"))}
										placeholder={t(kernelMessage("client.auth.email-placeholder"))}
										autoComplete={
											props.passkeyAutofill && props.mode === "login" ? "email webauthn" : "email"
										}
										onKeyDown={(event) => {
											if (event.key === "Enter") {
												event.preventDefault();
												passwordRef.current?.focus();
											}
										}}
									/>
								)}
							</form.Field>
							<form.Field
								name="password"
								validators={[
									{
										runOnMount: true,
										triggers: ["change", "blur"],
										run: ({ value }) => {
											if (props.mode === "signup") {
												return validateNewPassword(t, value);
											}
											return value === ""
												? t(kernelMessage("client.auth.validation.password-required"))
												: undefined;
										},
									},
								]}
							>
								{(field) => (
									<AuthTextField
										field={field}
										type="password"
										ref={passwordRef}
										onEdit={() => setServerError(undefined)}
										disabled={props.disabled || isSubmitting}
										label={t(kernelMessage("client.auth.password"))}
										hint={props.mode === "signup" ? t(passwordHint) : undefined}
										autoComplete={props.mode === "login" ? "current-password" : "new-password"}
									/>
								)}
							</form.Field>
						</>
					)}
				</form.Subscribe>
				{serverError && <FieldMessage>{t(serverError)}</FieldMessage>}
				<form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting] as const}>
					{([canSubmit, isSubmitting]) => (
						<Button
							width="full"
							type="submit"
							variant="primary"
							disabled={props.disabled || !canSubmit}
						>
							{t(isSubmitting ? content.pending : content.action)}
						</Button>
					)}
				</form.Subscribe>
			</AuthForm>
		</div>
	);
}
