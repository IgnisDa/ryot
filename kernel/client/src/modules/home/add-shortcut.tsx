import type {
	ApplicationActionReference,
	ApplicationHome,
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
	RadioGroup,
	RowGroup,
	Skeleton,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { type ReactNode, useState } from "react";

import { DEFAULT_PRESET_ID } from "#/modules/trackers/records-presets";

import { captureFormQuery } from "./numeric-capture";
import { actionOptionsQuery } from "./service";

export type HomeAction = (typeof ApplicationHome.Type)["actions"][number];

type Choice = { readonly id: string; readonly name: string };

const actionKey = (action: ApplicationActionReference) =>
	JSON.stringify([action.installationId, action.operationSlug]);

const choiceClassName =
	"flex w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-100 hover:bg-hover disabled:opacity-50 motion-reduce:transition-none pointer-coarse:min-h-12";

export function AddShortcutDialog(props: {
	readonly compact: boolean;
	readonly pending: boolean;
	readonly readOnly: boolean;
	readonly immediate?: boolean;
	readonly onClose: () => void;
	readonly failure: null | Message;
	readonly actions: readonly HomeAction[];
	readonly onAdd: (
		action: ApplicationActionReference,
		optionId: string,
		name: string,
		presetId?: string,
	) => void;
}) {
	const t = useT();
	const [actionId, setActionId] = useState(() =>
		props.actions.length === 1 ? actionKey(props.actions[0].action) : undefined,
	);
	const [choice, setChoice] = useState<Choice>();
	const [preset, setPreset] = useState<Choice>();
	const selected = props.actions.find(({ action }) => actionKey(action) === actionId);
	return (
		<Dialog
			onClose={props.onClose}
			dismissible={!props.pending}
			placement={props.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={
				props.immediate
					? t(kernelMessage("client.home.journal.log"))
					: t(kernelMessage("client.home.add.title"))
			}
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
								if (preset === undefined) {
									props.onAdd(selected.action, choice.id, choice.name);
									return;
								}
								props.onAdd(
									selected.action,
									choice.id,
									t(
										kernelMessage("client.home.shortcut.preset-name", {
											name: choice.name,
											preset: preset.name,
										}),
									),
									preset.id,
								);
							}}
						>
							{props.immediate
								? t(kernelMessage("client.home.journal.log"))
								: t(kernelMessage("client.home.add.submit"))}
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
							<RadioGroup
								value={actionId}
								className="divide-y divide-border"
								label={t(kernelMessage("client.home.add.action"))}
								onChange={(value) => {
									setActionId(value);
									setChoice(undefined);
									setPreset(undefined);
								}}
								options={props.actions.map(({ title, action }) => ({
									label: t(title),
									value: actionKey(action),
								}))}
								renderOption={(option, isSelected) => ({
									className: choiceClassName,
									content: (
										<>
											<ChoiceMark selected={isSelected} />
											<span className="min-w-0 flex-1 text-body font-medium text-text">
												{option.label}
											</span>
										</>
									),
								})}
							/>
						</ChoiceList>
					) : null}
					{selected === undefined ? null : (
						<ActionChoices
							value={choice?.id}
							action={selected.action}
							key={actionKey(selected.action)}
							onChange={(next) => {
								setChoice(next);
								setPreset(undefined);
							}}
						/>
					)}
					{selected === undefined || choice === undefined ? null : (
						<PresetChoices
							value={preset?.id}
							optionId={choice.id}
							onChange={setPreset}
							action={selected.action}
							key={JSON.stringify([actionKey(selected.action), choice.id])}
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
			<RowGroup>{props.children}</RowGroup>
		</div>
	);
}

function ChoiceMark(props: { readonly selected: boolean }) {
	return (
		<span
			aria-hidden="true"
			className={clsx(
				"size-4.5 shrink-0 rounded-full bg-surface transition-[border-width,border-color] duration-100 motion-reduce:transition-none",
				props.selected ? "border-[5px] border-accent-deep" : "border-[1.5px] border-border-strong",
			)}
		/>
	);
}

function PresetChoices(props: {
	readonly optionId: string;
	readonly value: string | undefined;
	readonly action: ApplicationActionReference;
	readonly onChange: (preset: Choice | undefined) => void;
}) {
	const t = useT();
	const query = useRyotQuery(captureFormQuery, { action: props.action, optionId: props.optionId });
	if (query.isPending) {
		return null;
	}
	if (query.data === undefined) {
		return (
			<StatusMessage
				tone="error"
				action={{ onClick: query.refetch, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.home.add.presets-failed"))}
			</StatusMessage>
		);
	}
	const named = (query.data?.presets ?? []).filter(({ id }) => id !== DEFAULT_PRESET_ID);
	if (named.length === 0) {
		return null;
	}
	const label = t(kernelMessage("client.home.add.preset"));
	return (
		<ChoiceList label={label}>
			<RadioGroup
				label={label}
				className="grid divide-y divide-border"
				value={props.value ?? DEFAULT_PRESET_ID}
				onChange={(id) => props.onChange(named.find((preset) => preset.id === id))}
				options={[
					{ value: DEFAULT_PRESET_ID, label: t(kernelMessage("client.records.form.default")) },
					...named.map((preset) => ({ value: preset.id, label: Text(preset.name) })),
				]}
				renderOption={(option, isSelected) => ({
					className: choiceClassName,
					content: (
						<>
							<ChoiceMark selected={isSelected} />
							<span className="min-w-0 flex-1 truncate text-body font-medium text-text">
								{option.label}
							</span>
						</>
					),
				})}
			/>
		</ChoiceList>
	);
}

function ActionChoices(props: {
	readonly value: string | undefined;
	readonly action: ApplicationActionReference;
	readonly onChange: (choice: Choice) => void;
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
	const label = t(kernelMessage("client.home.add.choice"));
	return (
		<ChoiceList label={label}>
			<RadioGroup
				label={label}
				value={props.value}
				className="grid max-h-72 divide-y divide-border overflow-y-auto overscroll-contain"
				options={query.data.options.map((option) => ({
					value: option.id,
					unit: option.unit,
					label: Text(option.name),
				}))}
				onChange={(id) => {
					const option = query.data?.options.find((candidate) => candidate.id === id);
					if (option !== undefined) {
						props.onChange({ id, name: option.name });
					}
				}}
				renderOption={(option, isSelected) => ({
					className: choiceClassName,
					content: (
						<>
							<ChoiceMark selected={isSelected} />
							<span className="min-w-0 flex-1 truncate text-body font-medium text-text">
								{option.label}
							</span>
							{option.unit === null ? null : (
								<span className="shrink-0 text-label text-text-muted">{option.unit}</span>
							)}
						</>
					),
				})}
			/>
		</ChoiceList>
	);
}
