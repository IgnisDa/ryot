import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { formatError } from "@ryot-io/plugin-client-sdk/react";
import { Button, Card, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Cause, Effect } from "effect";
import { useState } from "react";

import type { SettledAuthSession } from "#/modules/auth/service";
import { SettingsSection } from "#/modules/settings/settings-section";
import { Avatar } from "#/modules/shell/avatar";

type RenameResult =
	| { readonly name: string; readonly kind: "saved" }
	| { readonly draft: string; readonly error: unknown; readonly kind: "failed" };

type AccountProfileProps = {
	readonly isDemo: boolean;
	readonly isLoading: boolean;
	readonly onRetry: () => void;
	readonly isGenerating: boolean;
	readonly onGenerateAvatar: () => void;
	readonly generationError: null | Error;
	readonly identity: undefined | SettledAuthSession;
	readonly onRename: (name: string) => Effect.Effect<void, Error>;
};

export function AccountProfile(props: AccountProfileProps) {
	const t = useT();
	if (props.identity === undefined) {
		return (
			<SettingsSection
				title={t(kernelMessage("client.settings.account.profile.title"))}
				detail={t(kernelMessage("client.settings.account.profile.detail"))}
			>
				{props.isLoading ? (
					<StatusMessage tone="pending">
						{t(kernelMessage("client.settings.account.profile.loading"))}
					</StatusMessage>
				) : (
					<StatusMessage
						tone="error"
						action={{ onClick: props.onRetry, label: t(kernelMessage("common.action.try-again")) }}
					>
						{t(kernelMessage("client.settings.account.profile.load-failed"))}
					</StatusMessage>
				)}
			</SettingsSection>
		);
	}

	if (props.identity.status !== "authenticated") {
		return null;
	}
	const user = props.identity.user;

	return (
		<SettingsSection
			title={t(kernelMessage("client.settings.account.profile.title"))}
			detail={t(kernelMessage("client.settings.account.profile.detail"))}
		>
			<Card className="flex flex-col gap-3">
				<div className="flex flex-col gap-4 sm:flex-row sm:items-center">
					<div className="flex min-w-0 items-center gap-3 sm:flex-1">
						<Avatar name={user.name} image={user.image} className="size-16 text-body" />
						<div className="min-w-0 flex-1">
							<p className="truncate text-body font-semibold text-text">{user.name}</p>
							<p className="truncate text-body text-text-muted">{user.email}</p>
							<p className="truncate text-label text-text-subtle">
								{t(kernelMessage("client.settings.account.profile.id", { id: user.id }))}
							</p>
						</div>
					</div>
					<Button
						type="button"
						variant="secondary"
						disabled={props.isGenerating}
						onClick={props.onGenerateAvatar}
						className="flex items-center justify-center gap-2 self-start sm:self-auto"
					>
						<AppIcon name="rotate-ccw" className="text-text-muted" />
						{t(
							props.isGenerating
								? kernelMessage("client.settings.account.profile.generating")
								: kernelMessage("client.settings.account.profile.new-avatar"),
						)}
					</Button>
				</div>
				{!props.isDemo && (
					<AccountNameForm key={user.id} name={user.name} onRename={props.onRename} />
				)}
				{props.generationError !== null && (
					<StatusMessage tone="error" className="text-label">
						{formatError(
							t,
							props.generationError,
							kernelMessage("client.settings.account.profile.avatar-failed"),
						)}
					</StatusMessage>
				)}
			</Card>
		</SettingsSection>
	);
}

function AccountNameForm(props: {
	readonly name: string;
	readonly onRename: AccountProfileProps["onRename"];
}) {
	const t = useT();
	const [savedName, setSavedName] = useState(props.name);
	const [result, setResult] = useState<null | RenameResult>(null);
	const form = useAppForm({
		defaultValues: { name: props.name },
		onSubmit: ({ value }) => {
			const name = value.name.trim();
			const rename = props.onRename(name).pipe(
				Effect.matchCause({
					onFailure: (cause) =>
						setResult({ kind: "failed", draft: value.name, error: Cause.squash(cause) }),
					onSuccess: () => {
						form.reset({ name });
						setSavedName(name);
						setResult({ name, kind: "saved" });
					},
				}),
			);
			return Effect.runPromise(name === "" ? Effect.void : rename);
		},
	});

	return (
		<Form
			form={form}
			className="mt-2 border-t border-border pt-5"
			label={t(kernelMessage("client.settings.account.profile.title"))}
		>
			<form.Subscribe selector={(state) => [state.values.name, state.isSubmitting] as const}>
				{([draft, saving]) => {
					const name = draft.trim();
					const failure = result?.kind === "failed" && result.draft === draft ? result : null;
					const saved = result?.kind === "saved" && result.name === draft;
					const canSave = name.length > 0 && (name !== savedName || failure !== null);
					return (
						<>
							<div className="flex max-w-lg items-end gap-3">
								<form.Field name="name">
									{(field) => (
										<field.TextField
											required
											disabled={saving}
											autoComplete="name"
											className="min-w-0 flex-1"
											label={t(kernelMessage("client.settings.account.profile.name"))}
										/>
									)}
								</form.Field>
								<form.SubmitButton disabled={!canSave} className="shrink-0">
									{t(kernelMessage(saving ? "common.status.saving" : "common.action.save"))}
								</form.SubmitButton>
							</div>
							<div aria-live="polite" className="mt-2 min-h-5 text-label text-text-muted">
								{failure !== null && (
									<StatusMessage tone="error">
										{formatError(
											t,
											failure.error,
											kernelMessage("client.settings.account.profile.save-failed"),
										)}
									</StatusMessage>
								)}
								{saved && (
									<span className="inline-flex items-center gap-1.5 text-success">
										<AppIcon size="sm" name="check" />{" "}
										{t(kernelMessage("client.settings.account.profile.saved"))}
									</span>
								)}
								{failure === null &&
									!saved &&
									t(kernelMessage("client.settings.account.profile.name-hint"))}
							</div>
						</>
					);
				}}
			</form.Subscribe>
		</Form>
	);
}
