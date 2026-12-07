import type { PluginPackageId } from "@ryot-app/contract/schema/brands";
import type { LocalMessage } from "@ryot-app/i18n/message";
import type { BackgroundSubmissionOutcome } from "@ryot-app/plugin-client-contract";
import { createUuid } from "@ryot-app/ts-utils/uuid";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import {
	type Dispatch,
	type RefObject,
	type SetStateAction,
	useEffect,
	useRef,
	useState,
} from "react";

import type { RyotClient } from "../client/client";
import type { RyotClientError } from "../client/errors";
import type { RyotSchedule } from "../schedule";
import { useRyot, useRyotSchedule } from "./provider";
import { type RyotSubmission, snapshotRyotSubmission } from "./submission";

const SETTLEMENT_BUFFER = 16;

export type RyotBackgroundSubmission<
	Input,
	OperationInput extends Schema.Codec<unknown, unknown>,
> = {
	readonly slug: string;
	readonly packageId: PluginPackageId;
	readonly inputSchema: OperationInput;
	readonly label: (input: Input) => LocalMessage;
	readonly input: (submission: RyotSubmission<Input>) => OperationInput["Type"];
};

export const createRyotBackgroundSubmission = <
	Input,
	OperationInput extends Schema.Codec<unknown, unknown>,
>(
	definition: RyotBackgroundSubmission<Input, OperationInput>,
) => definition;

export type RyotBackgroundSubmissionState<Input> =
	| { readonly status: "idle" }
	| { readonly status: "rejected"; readonly error: RyotClientError }
	| { readonly status: "sending"; readonly submission: RyotSubmission<Input> }
	| {
			readonly status: "accepted";
			readonly submissionId: string;
			readonly submission: RyotSubmission<Input>;
	  }
	| {
			readonly status: "settled";
			readonly submissionId: string;
			readonly submission: RyotSubmission<Input>;
			readonly outcome: BackgroundSubmissionOutcome;
	  };

type Attempt<Input> = {
	submissionId: string | undefined;
	readonly submission: RyotSubmission<Input>;
};

const settleWhenFresh = <Input>(input: {
	readonly client: RyotClient;
	readonly submissionId: string;
	readonly schedule: RyotSchedule;
	readonly outcome: BackgroundSubmissionOutcome;
	readonly latest: RefObject<undefined | Attempt<Input>>;
	readonly setState: Dispatch<SetStateAction<RyotBackgroundSubmissionState<Input>>>;
}) => {
	const { outcome, submissionId } = input;
	const apply = () => {
		const current = input.latest.current;
		if (current?.submissionId === submissionId) {
			input.setState({ outcome, submissionId, status: "settled", submission: current.submission });
		}
	};
	if (outcome.status === "succeeded") {
		input.schedule.run(input.client.mutationCompleted.refresh, apply);
	} else {
		apply();
	}
};

export const useBackgroundSubmission = <
	Input,
	OperationInput extends Schema.Codec<unknown, unknown>,
>(
	definition: RyotBackgroundSubmission<Input, OperationInput>,
	options?: { readonly createId?: () => string },
) => {
	const client = useRyot();
	const schedule = useRyotSchedule();
	const [state, setState] = useState<RyotBackgroundSubmissionState<Input>>({ status: "idle" });
	const latest = useRef<undefined | Attempt<Input>>(undefined);
	const settled = useRef(new Map<string, BackgroundSubmissionOutcome>());

	const settle = (submissionId: string, outcome: BackgroundSubmissionOutcome) =>
		settleWhenFresh({ client, latest, outcome, schedule, setState, submissionId });

	useEffect(
		() =>
			client.operations.backgroundSettled(({ outcome, submissionId }) => {
				if (latest.current?.submissionId === submissionId) {
					settleWhenFresh({ client, latest, outcome, schedule, setState, submissionId });
					return;
				}
				settled.current.set(submissionId, outcome);
				for (const key of settled.current.keys()) {
					if (settled.current.size <= SETTLEMENT_BUFFER) {
						break;
					}
					settled.current.delete(key);
				}
			}),
		[client, schedule],
	);

	const submit = (
		input: Input,
		callbacks: {
			readonly onAccepted?: () => void;
			readonly onRejected?: (error: RyotClientError) => void;
		} = {},
	) => {
		const submission = snapshotRyotSubmission(
			input,
			(options?.createId ?? createUuid)(),
			schedule.now(),
		);
		const attempt: Attempt<Input> = { submission, submissionId: undefined };
		latest.current = attempt;
		setState({ submission, status: "sending" });
		schedule.run(
			client.operations
				.submitBackground({
					slug: definition.slug,
					packageId: definition.packageId,
					inputSchema: definition.inputSchema,
					input: definition.input(submission),
					submittedAt: submission.submittedAt,
					idempotencyKey: submission.submissionId,
					label: definition.label(submission.input),
				})
				.pipe(
					Effect.match({
						onFailure: (error) => {
							if (latest.current === attempt) {
								setState({ error, status: "rejected" });
							}
							callbacks.onRejected?.(error);
						},
						onSuccess: (submissionId) => {
							if (latest.current === attempt) {
								attempt.submissionId = submissionId;
								const outcome = settled.current.get(submissionId);
								settled.current.delete(submissionId);
								setState({ submission, submissionId, status: "accepted" });
								if (outcome !== undefined) {
									settle(submissionId, outcome);
								}
							}
							callbacks.onAccepted?.();
						},
					}),
				),
			() => {},
		);
		return submission;
	};

	return {
		state,
		submit,
		isSending: state.status === "sending",
		error: state.status === "rejected" ? state.error : null,
		last: state.status === "settled" ? state.outcome : null,
	};
};
