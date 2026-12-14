import type { ApplicationArrangement } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { MenuButton, Notice, RowGroup } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useId, useRef, useState } from "react";

import { pinActionMutation } from "#/modules/applications/service";
import { isNavigationConflict } from "#/modules/shell/navigation-editor/service";

import type { HomeAction } from "./add-shortcut";
import { ActionTarget } from "./daily-actions";
import type { PinnedAction } from "./layout";

export function PinnedActions(props: {
	readonly readOnly: boolean;
	readonly reload: () => void;
	readonly pins: readonly PinnedAction[];
	readonly numeric?: readonly HomeAction[];
	readonly arrangement: typeof ApplicationArrangement.Type;
}) {
	const t = useT();
	const headingId = useId();
	const schedule = useRyotSchedule();
	const mutation = useRyotMutation(pinActionMutation);
	const unconfirmed = useRef<null | {
		readonly key: string;
		readonly submission: { readonly submittedAt: string; readonly idempotencyKey: string };
	}>(null);
	const [failure, setFailure] = useState<null | Message>(null);
	const { pins } = props;
	if (pins.length === 0) {
		return null;
	}
	const unpin = (key: string) => {
		const expectedRevision = props.arrangement.revision;
		const attempt = JSON.stringify([expectedRevision, key]);
		if (unconfirmed.current?.key !== attempt) {
			unconfirmed.current = {
				key: attempt,
				submission: {
					idempotencyKey: createUuid(),
					submittedAt: new Date(schedule.now()).toISOString(),
				},
			};
		}
		setFailure(null);
		void Effect.runPromise(
			mutation
				.mutateEffect({ key, pinned: false, expectedRevision, ...unconfirmed.current.submission })
				.pipe(
					Effect.match({
						onSuccess: () => {
							unconfirmed.current = null;
						},
						onFailure: (error) => {
							const changed = isNavigationConflict(error);
							if (changed) {
								unconfirmed.current = null;
								props.reload();
							}
							setFailure(
								kernelMessage(changed ? "client.home.changed" : "client.home.edit-failed"),
							);
						},
					}),
				),
		);
	};
	return (
		<section className="grid gap-3" aria-labelledby={headingId}>
			<h2 id={headingId} className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.home.pinned"))}
			</h2>
			{failure === null ? null : <Notice tone="danger">{t(failure)}</Notice>}
			<RowGroup>
				<ul aria-labelledby={headingId} className="divide-y divide-border">
					{pins.map((pin) => (
						<PinnedRow
							pin={pin}
							key={pin.key}
							numeric={props.numeric ?? []}
							onUnpin={() => unpin(pin.key)}
							disabled={props.readOnly || mutation.isPending}
						/>
					))}
				</ul>
			</RowGroup>
		</section>
	);
}

function PinnedRow(props: {
	readonly pin: PinnedAction;
	readonly disabled: boolean;
	readonly onUnpin: () => void;
	readonly numeric: readonly HomeAction[];
}) {
	const t = useT();
	const name = formatDisplayText(t, props.pin.name);
	return (
		<li className="flex items-center gap-1 pr-2">
			<ActionTarget
				action={props.pin}
				numeric={props.numeric}
				label={t(kernelMessage("client.home.pinned.record", { name }))}
				className="group flex min-h-16 min-w-0 flex-1 items-center gap-4 px-4 py-3 transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
			>
				<AppIcon name={props.pin.icon} className="shrink-0 text-text-muted" />
				<span className="min-w-0 flex-1 truncate text-body font-semibold text-text">{name}</span>
				<span
					aria-hidden="true"
					className="flex size-8 shrink-0 items-center justify-center rounded-pill bg-accent-soft text-accent-text transition-colors duration-100 group-hover:bg-accent group-hover:text-accent-ink motion-reduce:transition-none"
				>
					<AppIcon name="plus" />
				</span>
			</ActionTarget>
			<MenuButton
				disabled={props.disabled}
				label={t(kernelMessage("client.home.shortcut.options", { name }))}
				items={[
					{
						icon: "x",
						key: "unpin",
						onSelect: props.onUnpin,
						label: t(kernelMessage("client.home.shortcut.remove")),
					},
				]}
			/>
		</li>
	);
}
