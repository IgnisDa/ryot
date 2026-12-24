import {
	type ChangePasswordBody,
	type ChangePasswordState,
	PASSWORD_MIN_LENGTH,
} from "@ryot-io/contract/modules/account/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Dialog, FieldMessage } from "@ryot-io/plugin-ui-sdk";
import { useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect } from "effect";
import { useId, useRef, useState } from "react";

import { validatePassword } from "#/modules/auth/form-values";
import { SettingsSection } from "#/modules/settings/settings-section";

type ChangePassword = (input: ChangePasswordBody) => Effect.Effect<ChangePasswordState, Error>;

export function AccountPassword(props: {
	readonly email: string;
	readonly onChangePassword: ChangePassword;
}) {
	const t = useT();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	const [changed, setChanged] = useState(false);
	return (
		<SettingsSection
			title={t(kernelMessage("client.settings.account.password.title"))}
			detail={t(kernelMessage("client.settings.account.password.detail"))}
		>
			<div className="flex flex-wrap items-center gap-3">
				<Button
					type="button"
					ref={triggerRef}
					variant="secondary"
					onClick={() => {
						setChanged(false);
						setOpen(true);
					}}
				>
					{t(kernelMessage("client.settings.account.password.change"))}
				</Button>
				<div aria-live="polite" className="text-label">
					{changed && (
						<span className="inline-flex items-center gap-1.5 text-success">
							<AppIcon size="sm" name="check" />
							{t(kernelMessage("client.settings.account.password.changed"))}
						</span>
					)}
				</div>
			</div>
			{open && (
				<ChangePasswordDialog
					email={props.email}
					triggerRef={triggerRef}
					onClose={() => setOpen(false)}
					onChangePassword={props.onChangePassword}
					onChanged={() => {
						setOpen(false);
						setChanged(true);
					}}
				/>
			)}
		</SettingsSection>
	);
}

function ChangePasswordDialog(props: {
	readonly email: string;
	readonly onClose: () => void;
	readonly onChanged: () => void;
	readonly onChangePassword: ChangePassword;
	readonly triggerRef: React.RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const formId = useId();
	const currentRef = useRef<HTMLInputElement>(null);
	const [wrong, setWrong] = useState<string>();
	const [error, setError] = useState<Message>();
	const form = useAppForm({
		defaultValues: { newPassword: "", confirmation: "", currentPassword: "" },
		onSubmit: ({ value: { confirmation, ...input } }) => {
			setError(undefined);
			if (input.newPassword !== confirmation) {
				setError(kernelMessage("client.route.reset-password.passwords-differ"));
				return undefined;
			}
			const finish = (state: ChangePasswordState) => {
				if (state === "changed") {
					props.onChanged();
				} else if (state === "wrong-password") {
					setWrong(input.currentPassword);
					currentRef.current?.focus();
				} else {
					setError(
						state === "too-many-attempts"
							? kernelMessage("client.settings.account.password.too-many")
							: kernelMessage("client.settings.account.password.failed"),
					);
				}
			};
			return Effect.runPromise(
				props
					.onChangePassword(input)
					.pipe(Effect.matchCause({ onSuccess: finish, onFailure: () => finish("denied") })),
			);
		},
	});
	const title = t(kernelMessage("client.settings.account.password.change"));
	return (
		<form.Subscribe
			selector={({ values, canSubmit, isSubmitting }) => ({
				saving: isSubmitting,
				wrongPassword: wrong !== undefined && values.currentPassword === wrong,
				ready:
					canSubmit &&
					values.currentPassword !== "" &&
					values.newPassword !== "" &&
					values.confirmation !== "",
			})}
		>
			{({ ready, saving, wrongPassword }) => (
				<Dialog
					title={title}
					dismissible={!saving}
					onClose={props.onClose}
					initialFocusRef={currentRef}
					triggerRef={props.triggerRef}
					closeLabel={t(kernelMessage("common.action.close"))}
					footer={
						<>
							<Button type="button" disabled={saving} variant="secondary" onClick={props.onClose}>
								{t(kernelMessage("common.action.cancel"))}
							</Button>
							<Button
								type="submit"
								form={formId}
								loading={saving}
								variant="primary"
								disabled={!ready || wrongPassword}
							>
								{title}
							</Button>
						</>
					}
				>
					<form
						noValidate
						id={formId}
						className="grid gap-4"
						onSubmit={(event) => {
							event.preventDefault();
							void form.handleSubmit();
						}}
					>
						<input hidden readOnly type="email" value={props.email} autoComplete="username" />
						<form.Field name="currentPassword">
							{(field) => (
								<field.TextField
									type="password"
									ref={currentRef}
									disabled={saving}
									autoComplete="current-password"
									label={t(kernelMessage("client.settings.account.password.current"))}
									error={
										wrongPassword
											? t(kernelMessage("client.settings.account.password.wrong"))
											: undefined
									}
								/>
							)}
						</form.Field>
						<form.Field
							name="newPassword"
							validators={[
								{
									triggers: ["change", "blur"],
									run: ({ value }) => (value === "" ? undefined : validatePassword(t, value)),
								},
							]}
						>
							{(field) => (
								<field.TextField
									type="password"
									disabled={saving}
									autoComplete="new-password"
									label={t(kernelMessage("client.route.reset-password.new-password"))}
									hint={t(
										kernelMessage("client.settings.account.password.length-hint", {
											minimum: PASSWORD_MIN_LENGTH,
										}),
									)}
								/>
							)}
						</form.Field>
						<form.Field name="confirmation">
							{(field) => (
								<field.TextField
									type="password"
									disabled={saving}
									autoComplete="new-password"
									label={t(kernelMessage("client.route.reset-password.confirm-password"))}
								/>
							)}
						</form.Field>
						{error && <FieldMessage>{t(error)}</FieldMessage>}
					</form>
				</Dialog>
			)}
		</form.Subscribe>
	);
}
