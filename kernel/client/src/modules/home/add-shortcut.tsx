import type {
	ApplicationActionReference,
	ApplicationHome,
	NumericActionOption,
} from "@ryot-io/contract/modules/applications/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import {
	Button,
	Dialog,
	EmptyState,
	Notice,
	RadioList,
	RowGroup,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { type ReactNode, useState } from "react";

import { RecordMark } from "./record-mark";
import { actionOptionsQuery } from "./service";

export type HomeAction = (typeof ApplicationHome.Type)["actions"][number];

type Choice = { readonly id: string; readonly name: string };

const actionKey = (action: ApplicationActionReference) =>
	JSON.stringify([action.installationId, action.operationSlug]);

/** Asks what an action should record; the pick itself leads on, with nothing more to confirm. */
export function PickOptionDialog(props: {
	readonly compact: boolean;
	readonly action: HomeAction;
	readonly onClose: () => void;
	readonly onPick: (optionId: string) => void;
}) {
	const t = useT();
	const title = t(props.action.title);
	return (
		<Dialog
			title={title}
			onClose={props.onClose}
			placement={props.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
		>
			<ActionOptions action={props.action.action}>
				{(options) => (
					<RowGroup>
						<ul aria-label={title} className="divide-y divide-border">
							{options.map((option) => (
								<li key={option.id}>
									<button
										type="button"
										onClick={() => props.onPick(option.id)}
										className="group flex min-h-12 w-full min-w-0 items-center gap-3 px-4 py-2 text-left transition-colors duration-100 hover:bg-hover motion-reduce:transition-none"
									>
										<span className="min-w-0 flex-1 truncate text-body font-medium text-text">
											{option.name}
										</span>
										{option.unit === null ? null : (
											<span className="shrink-0 text-label text-text-muted">{option.unit}</span>
										)}
										<RecordMark />
									</button>
								</li>
							))}
						</ul>
					</RowGroup>
				)}
			</ActionOptions>
		</Dialog>
	);
}

export function AddShortcutDialog(props: {
	readonly compact: boolean;
	readonly pending: boolean;
	readonly readOnly: boolean;
	readonly onClose: () => void;
	readonly failure: null | Message;
	readonly actions: readonly HomeAction[];
	readonly onAdd: (action: ApplicationActionReference, optionId: string, name: string) => void;
}) {
	const t = useT();
	const [actionId, setActionId] = useState(() =>
		props.actions.length === 1 ? actionKey(props.actions[0].action) : undefined,
	);
	const [choice, setChoice] = useState<Choice>();
	const selected = props.actions.find(({ action }) => actionKey(action) === actionId);
	return (
		<Dialog
			onClose={props.onClose}
			dismissible={!props.pending}
			placement={props.compact ? "sheet" : "center"}
			title={t(kernelMessage("client.home.add.title"))}
			closeLabel={t(kernelMessage("common.action.close"))}
			footer={
				props.actions.length === 0 ? undefined : (
					<>
						<Button variant="secondary" onClick={props.onClose} disabled={props.pending}>
							{t(kernelMessage("common.action.cancel"))}
						</Button>
						<Button
							loading={props.pending}
							disabled={
								props.pending || props.readOnly || selected === undefined || choice === undefined
							}
							onClick={() => {
								if (selected === undefined || choice === undefined) {
									return;
								}
								props.onAdd(selected.action, choice.id, choice.name);
							}}
						>
							{t(kernelMessage("client.home.add.submit"))}
						</Button>
					</>
				)
			}
		>
			{props.actions.length === 0 ? (
				<EmptyState
					className="py-6"
					icon={<AppIcon size="lg" name="zap" />}
					title={t(kernelMessage("client.home.add.no-actions.title"))}
					description={t(kernelMessage("client.home.add.no-actions.description"))}
				/>
			) : (
				<fieldset disabled={props.pending} className="grid min-w-0 gap-5 border-0 p-0">
					{props.actions.length > 1 ? (
						<ChoiceList label={t(kernelMessage("client.home.add.action"))}>
							<RadioList
								variant="card"
								value={actionId}
								label={t(kernelMessage("client.home.add.action"))}
								onChange={(value) => {
									setActionId(value);
									setChoice(undefined);
								}}
								options={props.actions.map(({ title, action }) => ({
									label: t(title),
									value: actionKey(action),
								}))}
							/>
						</ChoiceList>
					) : null}
					{selected === undefined ? null : (
						<ActionChoices
							value={choice?.id}
							onChange={setChoice}
							action={selected.action}
							key={actionKey(selected.action)}
						/>
					)}
					{props.failure === null ? null : <Notice tone="danger">{t(props.failure)}</Notice>}
				</fieldset>
			)}
		</Dialog>
	);
}

function ChoiceList(props: { readonly label: Text; readonly children: ReactNode }) {
	return (
		<div className="grid gap-2">
			<p aria-hidden="true" className="text-label font-semibold text-text-muted">
				{props.label}
			</p>
			{props.children}
		</div>
	);
}

function ActionChoices(props: {
	readonly value: string | undefined;
	readonly action: ApplicationActionReference;
	readonly onChange: (choice: Choice) => void;
}) {
	const label = useT()(kernelMessage("client.home.add.choice"));
	return (
		<ActionOptions action={props.action}>
			{(options) => (
				<ChoiceList label={label}>
					<RadioList
						label={label}
						variant="card"
						value={props.value}
						className="max-h-72 overflow-y-auto overscroll-contain"
						options={options.map((option) => ({
							value: option.id,
							label: Text(option.name),
							description: option.unit === null ? undefined : Text(option.unit),
						}))}
						onChange={(id) => {
							const option = options.find((candidate) => candidate.id === id);
							if (option !== undefined) {
								props.onChange({ id, name: option.name });
							}
						}}
					/>
				</ChoiceList>
			)}
		</ActionOptions>
	);
}

function ActionOptions(props: {
	readonly action: ApplicationActionReference;
	readonly children: (options: readonly NumericActionOption[]) => ReactNode;
}) {
	const t = useT();
	const query = useRyotQuery(actionOptionsQuery, props.action);
	if (query.isPending) {
		return (
			<div
				role="status"
				className="grid gap-2"
				aria-label={t(kernelMessage("client.home.add.choices-loading"))}
			>
				<Skeleton className="h-4 w-28" />
				<Skeleton className="h-36 w-full rounded-lg" />
			</div>
		);
	}
	if (query.data === undefined) {
		return (
			<StatusMessage
				tone="error"
				action={{ onClick: query.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.home.add.choices-failed"))}
			</StatusMessage>
		);
	}
	if (query.data === null) {
		return <Notice tone="warning">{t(kernelMessage("client.home.add.action-unavailable"))}</Notice>;
	}
	if (query.data.options.length === 0) {
		return (
			<p className="text-body text-text-muted">{t(kernelMessage("client.home.add.no-choices"))}</p>
		);
	}
	return props.children(query.data.options);
}
