import type { WriteAccess } from "@ryot-io/contract/oauth";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { Button, CopyField, Dialog, Notice, SegmentedControl } from "@ryot-io/plugin-ui-sdk";
import { Form, useAppForm } from "@ryot-io/plugin-ui-sdk/form";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { Effect } from "effect";
import { type RefObject, useRef, useState } from "react";

import { useShareAction } from "#/modules/device/share";

import { createApiKeyMutation } from "./service";
import { WriteAccessField } from "./write-access";

const DAY_MS = 86_400_000;

const expiryOptions = [
	{ days: 30, value: "30", label: kernelMessage("client.access.expiry.days", { count: 30 }) },
	{ days: 90, value: "90", label: kernelMessage("client.access.expiry.days", { count: 90 }) },
	{ days: 365, value: "365", label: kernelMessage("client.access.expiry.years", { count: 1 }) },
	{ days: null, value: "never", label: kernelMessage("client.access.expiry.never") },
] as const;

type Expiry = (typeof expiryOptions)[number]["value"];

type Created = { readonly key: string; readonly name: string };

type CreateApiKeyValues = {
	readonly name: string;
	readonly expiry: Expiry;
	readonly writeAccess: WriteAccess;
};

const defaultValues: CreateApiKeyValues = { name: "", expiry: "90", writeAccess: "confirm" };

const expiryDays = (expiry: Expiry) =>
	expiryOptions.find((option) => option.value === expiry)?.days ?? null;

export function CreateApiKeyDialog(props: {
	readonly onClose: () => void;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const t = useT();
	const schedule = useRyotSchedule();
	const create = useRyotMutation(createApiKeyMutation);
	const nameRef = useRef<HTMLInputElement>(null);
	const [created, setCreated] = useState<null | Created>(null);
	const form = useAppForm({
		defaultValues,
		onSubmit: ({ value }) => {
			const name = value.name.trim();
			return Effect.runPromise(
				create
					.mutateEffect({
						name,
						writeAccess: value.writeAccess,
						expiresInDays: expiryDays(value.expiry),
					})
					.pipe(
						Effect.match({
							onFailure: () => undefined,
							onSuccess: ({ key }) => setCreated({ key, name }),
						}),
					),
			);
		},
	});

	if (created !== null) {
		return (
			<Dialog
				onClose={props.onClose}
				triggerRef={props.triggerRef}
				closeLabel={t(kernelMessage("common.action.close"))}
				title={t(kernelMessage("client.access.create.saved-title"))}
				description={t(kernelMessage("client.access.create.saved-description"))}
				footer={<Button onClick={props.onClose}>{t(kernelMessage("common.action.done"))}</Button>}
			>
				<RevealedKey created={created} />
			</Dialog>
		);
	}

	return (
		<form.AppForm>
			<Dialog
				onClose={props.onClose}
				initialFocusRef={nameRef}
				triggerRef={props.triggerRef}
				dismissible={!create.isPending}
				closeLabel={t(kernelMessage("common.action.close"))}
				title={t(kernelMessage("client.access.create.title"))}
				description={t(kernelMessage("client.access.create.description"))}
				footer={
					<>
						<Button variant="ghost" onClick={props.onClose} disabled={create.isPending}>
							{t(kernelMessage("common.action.cancel"))}
						</Button>
						<form.SubmitButton>{t(kernelMessage("client.access.create.submit"))}</form.SubmitButton>
					</>
				}
			>
				<Form
					form={form}
					className="grid gap-5"
					label={t(kernelMessage("client.access.create.title"))}
				>
					<form.Field
						name="name"
						validators={[
							{
								triggers: ["change", "blur"],
								run: ({ value }) =>
									value.trim() === ""
										? t(kernelMessage("client.access.create.name-required"))
										: undefined,
							},
						]}
					>
						{(field) => (
							<field.TextField
								ref={nameRef}
								autoComplete="off"
								label={t(kernelMessage("client.access.create.name-label"))}
								placeholder={t(kernelMessage("client.access.create.name-placeholder"))}
							/>
						)}
					</form.Field>
					<form.Field name="writeAccess">
						{(field) => (
							<WriteAccessField
								value={field.value}
								disabled={create.isPending}
								onChange={field.handleChange}
							/>
						)}
					</form.Field>
					<form.Field name="expiry">
						{(field) => {
							const days = expiryDays(field.value);
							return (
								<div className="grid gap-1.5">
									<span aria-hidden="true" className="text-label font-medium text-text">
										{t(kernelMessage("client.access.create.expiration"))}
									</span>
									<SegmentedControl
										fill
										value={field.value}
										onChange={field.handleChange}
										label={t(kernelMessage("client.access.create.expiration"))}
										options={expiryOptions.map((option) => ({
											value: option.value,
											label: t(option.label),
											content: t(option.label),
										}))}
									/>
									<p className="text-label text-text-muted">
										{t(
											days === null
												? kernelMessage("client.access.create.expiry-never-hint")
												: kernelMessage("client.access.create.expiry-date-hint", {
														date: new Date(schedule.now() + days * DAY_MS),
													}),
										)}
									</p>
								</div>
							);
						}}
					</form.Field>
					{create.error !== null ? (
						<Notice tone="danger">{t(kernelMessage("client.access.create.failed"))}</Notice>
					) : null}
				</Form>
			</Dialog>
		</form.AppForm>
	);
}

function RevealedKey(props: { readonly created: Created }) {
	const t = useT();
	const shareAction = useShareAction();
	return (
		<div className="grid gap-4">
			<CopyField
				multiline
				value={props.created.key}
				label={props.created.name}
				action={shareAction({ text: props.created.key })}
			/>
			<div className="grid gap-1.5">
				<span className="text-label font-medium text-text">
					{t(kernelMessage("client.access.create.usage-title"))}
				</span>
				<p className="text-label text-text-muted">
					{t(kernelMessage("client.access.create.usage-detail"))}
				</p>
				<code className="rounded-md bg-surface-2 px-3 py-2 font-mono text-label text-text">
					{t(kernelMessage("client.access.create.usage-header"))}
				</code>
			</div>
			<Notice tone="warning" icon={<AppIcon name="lock" />}>
				{t(kernelMessage("client.access.create.leak-warning"))}
			</Notice>
		</div>
	);
}
