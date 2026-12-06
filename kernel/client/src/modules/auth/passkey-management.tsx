import type { Message } from "@ryot-app/i18n/message";
import { useT } from "@ryot-app/i18n/react";
import { kernelMessage } from "@ryot-app/kernel-messages/message";
import {
	Button,
	DestructiveConfirmation,
	Field,
	FieldMessage,
	StatusMessage,
	TextField,
} from "@ryot-app/plugin-ui-sdk";
import { AppIcon } from "@ryot-app/plugin-ui-sdk/icon";
import { Effect } from "effect";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type {
	HostedAuthError,
	HostedAuthService,
	HostedPasskey,
} from "#/modules/auth/hosted-service";

type PasskeyActions = Pick<
	HostedAuthService["Service"],
	"addPasskey" | "listPasskeys" | "deletePasskey" | "renamePasskey"
>;

type PasskeyList =
	| { readonly kind: "loading" }
	| { readonly kind: "failed"; readonly reason: Message }
	| { readonly kind: "ready"; readonly passkeys: readonly HostedPasskey[] };

const PASSKEY_REAUTHENTICATION_REQUIRED = "PASSKEY_REAUTHENTICATION_REQUIRED";

export function PasskeyManagement(props: {
	readonly onDone: () => void;
	readonly actions: PasskeyActions;
	readonly onReauthenticate: () => void;
}) {
	const t = useT();
	const [list, setList] = useState<PasskeyList>({ kind: "loading" });
	const [error, setError] = useState<Message>();
	const [pending, setPending] = useState<"add" | "change">();
	const [editing, setEditing] = useState<string>();
	const [deleting, setDeleting] = useState<HostedPasskey>();
	const controller = useRef(new AbortController());
	useEffect(() => () => controller.current.abort(), []);

	function fetchList() {
		void Effect.runPromiseExit(
			props.actions.listPasskeys.pipe(
				Effect.match({
					onSuccess: (passkeys) => setList({ passkeys, kind: "ready" }),
					onFailure: (failure) => setList({ kind: "failed", reason: failure.reason }),
				}),
			),
			{ signal: controller.current.signal },
		);
	}

	const fetchOnMount = useEffectEvent(fetchList);
	useEffect(() => fetchOnMount(), []);

	function load() {
		setList({ kind: "loading" });
		fetchList();
	}

	function run(
		kind: "add" | "change",
		operation: Effect.Effect<void, HostedAuthError>,
		onSuccess?: () => void,
	) {
		setPending(kind);
		setError(undefined);
		void Effect.runPromiseExit(
			operation.pipe(
				Effect.andThen(props.actions.listPasskeys),
				Effect.match({
					onSuccess: (passkeys) => {
						setList({ passkeys, kind: "ready" });
						onSuccess?.();
					},
					onFailure: (failure) => {
						if (failure.code === PASSKEY_REAUTHENTICATION_REQUIRED) {
							props.onReauthenticate();
							return;
						}
						if (failure.code !== "ERROR_CEREMONY_ABORTED") {
							setError(failure.reason);
						}
					},
				}),
				Effect.ensuring(Effect.sync(() => setPending(undefined))),
			),
			{ signal: controller.current.signal },
		);
	}

	const label = (passkey: HostedPasskey) =>
		passkey.name ?? t(kernelMessage("client.auth.passkeys.unnamed"));

	return (
		<div className="ui-stack">
			<div>
				<h1 id="auth-title" className="ui-heading">
					{t(kernelMessage("client.settings.account.passkeys.title"))}
				</h1>
				<p className="ui-subtitle">{t(kernelMessage("client.auth.passkeys.subtitle"))}</p>
			</div>
			{list.kind === "loading" && (
				<StatusMessage tone="pending">
					{t(kernelMessage("client.auth.passkeys.loading"))}
				</StatusMessage>
			)}
			{list.kind === "failed" && (
				<StatusMessage
					tone="error"
					action={{ onClick: load, label: t(kernelMessage("common.action.retry")) }}
				>
					{t(list.reason)}
				</StatusMessage>
			)}
			{list.kind === "ready" && list.passkeys.length === 0 && (
				<p className="text-sm text-text-muted">{t(kernelMessage("client.auth.passkeys.empty"))}</p>
			)}
			{list.kind === "ready" && list.passkeys.length > 0 && (
				<ul className="ui-stack" aria-label={t(kernelMessage("client.auth.passkeys.list-label"))}>
					{list.passkeys.map((passkey) => (
						<li
							key={passkey.id}
							className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface p-3"
						>
							{editing === passkey.id ? (
								<RenamePasskeyForm
									initialName={label(passkey)}
									pending={pending !== undefined}
									onCancel={() => setEditing(undefined)}
									onSave={(name) =>
										run("change", props.actions.renamePasskey(passkey.id, name), () =>
											setEditing(undefined),
										)
									}
								/>
							) : (
								<>
									<span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-text">
										<AppIcon size={18} name="key-round" />
									</span>
									<span className="min-w-0 flex-1">
										<span className="block truncate font-semibold text-text">{label(passkey)}</span>
										<span className="block text-sm text-text-muted">
											{t(kernelMessage("client.auth.passkeys.added", { date: passkey.createdAt }))}
										</span>
									</span>
									<span className="flex gap-1">
										<Button
											type="button"
											variant="ghost"
											disabled={pending !== undefined}
											onClick={() => setEditing(passkey.id)}
											aria-label={t(
												kernelMessage("client.auth.passkeys.rename-label", {
													name: label(passkey),
												}),
											)}
										>
											{t(kernelMessage("client.auth.passkeys.rename"))}
										</Button>
										<Button
											type="button"
											variant="dangerGhost"
											disabled={pending !== undefined}
											onClick={() => setDeleting(passkey)}
											aria-label={t(
												kernelMessage("client.auth.passkeys.delete-label", {
													name: label(passkey),
												}),
											)}
										>
											{t(kernelMessage("common.action.delete"))}
										</Button>
									</span>
								</>
							)}
						</li>
					))}
				</ul>
			)}
			{error && <FieldMessage>{t(error)}</FieldMessage>}
			<Button
				type="button"
				variant="primary"
				className="w-full"
				onClick={() => run("add", props.actions.addPasskey)}
				disabled={pending !== undefined || list.kind !== "ready"}
			>
				{t(
					pending === "add"
						? kernelMessage("client.auth.passkeys.adding")
						: kernelMessage("client.auth.passkeys.add"),
				)}
			</Button>
			<Button type="button" variant="ghost" onClick={props.onDone}>
				{t(kernelMessage("common.action.done"))}
			</Button>
			{deleting && (
				<DestructiveConfirmation
					pending={pending === "change"}
					onClose={() => setDeleting(undefined)}
					title={t(kernelMessage("client.auth.passkeys.delete-title"))}
					actionLabel={t(kernelMessage("client.auth.passkeys.delete-action"))}
					detail={t(kernelMessage("client.auth.passkeys.delete-detail", { name: label(deleting) }))}
					onConfirm={() =>
						run("change", props.actions.deletePasskey(deleting.id), () => setDeleting(undefined))
					}
				/>
			)}
		</div>
	);
}

function RenamePasskeyForm(props: {
	readonly pending: boolean;
	readonly initialName: string;
	readonly onCancel: () => void;
	readonly onSave: (name: string) => void;
}) {
	const t = useT();
	const [name, setName] = useState(props.initialName);
	const trimmed = name.trim();

	return (
		<form
			noValidate
			className="ui-stack w-full"
			onSubmit={(event) => {
				event.preventDefault();
				if (trimmed !== "") {
					props.onSave(trimmed);
				}
			}}
		>
			<Field label={t(kernelMessage("client.auth.passkeys.name"))}>
				{(control) => (
					<TextField
						{...control}
						autoFocus
						value={name}
						maxLength={100}
						autoComplete="off"
						className="w-full"
						disabled={props.pending}
						onChange={(event) => setName(event.currentTarget.value)}
					/>
				)}
			</Field>
			<div className="flex justify-end gap-2">
				<Button type="button" variant="ghost" disabled={props.pending} onClick={props.onCancel}>
					{t(kernelMessage("common.action.cancel"))}
				</Button>
				<Button type="submit" variant="primary" disabled={props.pending || trimmed === ""}>
					{t(kernelMessage("common.action.save"))}
				</Button>
			</div>
		</form>
	);
}
