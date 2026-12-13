import type {
	ApplicationDestination,
	CaptureForm,
} from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PluginBackgroundOperationRequest } from "@ryot-io/plugin-client-contract";
import { Button, Dialog, Skeleton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { Effect } from "effect";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

import type { CapturedAnswers } from "#/modules/background-submissions/recovery";
import { PresetFields, type PresetFieldsValue } from "#/modules/trackers/preset-fields";

export type CaptureRequest = Pick<
	PluginBackgroundOperationRequest,
	"input" | "packageId" | "operationSlug"
>;

export type CaptureOutcome =
	| { readonly kind: "cancelled" }
	| { readonly kind: "proceed"; readonly captured?: CapturedAnswers };

type LoadCaptureForm = (request: CaptureRequest) => Effect.Effect<null | CaptureForm, unknown>;

type Prompt = {
	readonly id: number;
	readonly attempt: number;
	readonly request: CaptureRequest;
	readonly resolve: (outcome: CaptureOutcome) => void;
};

const cancelled: CaptureOutcome = { kind: "cancelled" };

export const asksCaptureQuestions = (
	catalog: undefined | readonly ApplicationDestination[],
	request: CaptureRequest,
) =>
	catalog === undefined ||
	catalog.some(
		(destination) =>
			destination.packageId === request.packageId &&
			destination.tracker?.captureOperation === request.operationSlug,
	);

type DialogState =
	| { readonly status: "failed" }
	| { readonly shown: boolean; readonly status: "loading" }
	| { readonly status: "ready"; readonly form: CaptureForm };

export function useCaptureQuestions(options: {
	readonly active: boolean;
	readonly compact: boolean;
	readonly load: LoadCaptureForm;
	readonly safeAreaBottom: number;
}) {
	const [prompt, setPrompt] = useState<Prompt | undefined>(undefined);
	const current = useRef<Prompt | undefined>(undefined);
	const mounted = useRef(false);
	const nextId = useRef(0);
	const ask = useCallback(
		(request: CaptureRequest) =>
			Effect.callback<CaptureOutcome>((resume) => {
				if (!mounted.current || current.current !== undefined) {
					resume(Effect.succeed(cancelled));
					return Effect.void;
				}
				nextId.current += 1;
				const id = nextId.current;
				const clear = () => {
					if (current.current?.id !== id) {
						return false;
					}
					current.current = undefined;
					setPrompt(undefined);
					return true;
				};
				const entry: Prompt = {
					id,
					request,
					attempt: 0,
					resolve: (outcome) => {
						if (clear()) {
							resume(Effect.succeed(outcome));
						}
					},
				};
				current.current = entry;
				setPrompt(entry);
				return Effect.sync(clear);
			}),
		[],
	);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
			current.current?.resolve(cancelled);
		};
	}, []);
	useEffect(() => {
		if (!options.active) {
			current.current?.resolve(cancelled);
		}
	}, [options.active]);
	const dialog: ReactNode =
		prompt === undefined ? null : (
			<CaptureQuestionsDialog
				load={options.load}
				request={prompt.request}
				compact={options.compact}
				shown={prompt.attempt > 0}
				onResolve={prompt.resolve}
				key={`${prompt.id}:${prompt.attempt}`}
				safeAreaBottom={options.safeAreaBottom}
				onRetry={() =>
					setPrompt((shown) =>
						shown?.id === prompt.id ? { ...shown, attempt: shown.attempt + 1 } : shown,
					)
				}
			/>
		);
	return { ask, dialog };
}

function CaptureQuestionsDialog(props: {
	readonly shown: boolean;
	readonly compact: boolean;
	readonly onRetry: () => void;
	readonly load: LoadCaptureForm;
	readonly safeAreaBottom: number;
	readonly request: CaptureRequest;
	readonly onResolve: (outcome: CaptureOutcome) => void;
}) {
	const t = useT();
	const formId = useId();
	const latest = useRef(props);
	useLayoutEffect(() => {
		latest.current = props;
	});
	const [state, setState] = useState<DialogState>({ status: "loading", shown: props.shown });
	const [answered, setAnswered] = useState<undefined | PresetFieldsValue>(undefined);
	const [showErrors, setShowErrors] = useState(false);
	useEffect(() => {
		const { load, request } = latest.current;
		const fiber = Effect.runFork(
			load(request).pipe(
				Effect.matchEffect({
					onFailure: () => Effect.sync(() => setState({ status: "failed" })),
					onSuccess: (form) =>
						Effect.sync(() => {
							if (form === null) {
								latest.current.onResolve({ kind: "proceed" });
							} else {
								setState({ form, status: "ready" });
							}
						}),
				}),
			),
		);
		return () => {
			fiber.interruptUnsafe();
		};
	}, []);
	if (state.status === "loading" && !state.shown) {
		return null;
	}
	const back = () => props.onResolve(cancelled);
	const backButton = (
		<Button onClick={back} variant="secondary">
			{t(kernelMessage("common.action.back"))}
		</Button>
	);
	const dialog = (content: ReactNode, extra: { title?: string; footer: ReactNode }) => (
		<Dialog
			size="md"
			onClose={back}
			footer={extra.footer}
			safeAreaBottom={props.safeAreaBottom}
			placement={props.compact ? "sheet" : "center"}
			closeLabel={t(kernelMessage("common.action.close"))}
			title={
				extra.title === undefined
					? t(kernelMessage("client.trackers.capture.title"))
					: formatDisplayText(t, extra.title)
			}
			{...(state.status === "ready"
				? { description: t(kernelMessage("client.trackers.capture.private")) }
				: {})}
		>
			{content}
		</Dialog>
	);
	if (state.status === "loading") {
		return dialog(
			<div
				role="status"
				className="grid gap-3"
				aria-label={t(kernelMessage("common.status.loading"))}
			>
				<Skeleton className="h-4 w-24" />
				<Skeleton className="h-10 w-full" />
			</div>,
			{ footer: backButton },
		);
	}
	if (state.status === "failed") {
		return dialog(
			<StatusMessage
				tone="error"
				action={{ onClick: props.onRetry, label: t(kernelMessage("common.action.try-again")) }}
			>
				{t(kernelMessage("client.trackers.capture.load-failed"))}
			</StatusMessage>,
			{ footer: backButton },
		);
	}
	const { form } = state;
	return dialog(
		<form
			noValidate
			id={formId}
			onSubmit={(event) => {
				event.preventDefault();
				if (answered === undefined || !answered.valid) {
					setShowErrors(true);
					return;
				}
				props.onResolve({
					kind: "proceed",
					captured: {
						title: form.title,
						fields: form.fields,
						capture: {
							key: form.key,
							scope: form.scope,
							revision: form.revision,
							answers: answered.answers,
							...(answered.presetId === undefined ? {} : { presetId: answered.presetId }),
						},
					},
				});
			}}
		>
			<PresetFields
				fields={form.fields}
				presets={form.presets}
				onChange={setAnswered}
				showErrors={showErrors}
			/>
		</form>,
		{
			title: form.title,
			footer: (
				<>
					{backButton}
					<Button type="submit" form={formId}>
						{t(kernelMessage("common.action.save"))}
					</Button>
				</>
			),
		},
	);
}
