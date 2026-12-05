import { Context, Effect, Layer, Ref } from "effect";

import { ScriptRunRepository } from "./repository";

export type RecordedScriptRunCall =
	| { readonly type: "start"; readonly run: Parameters<Repository["startWorkflow"]>[0] }
	| {
			readonly id: string;
			readonly type: "finish";
			readonly status: Parameters<Repository["finishWorkflow"]>[1];
			readonly outcome: Parameters<Repository["finishWorkflow"]>[2];
	  };

type Repository = ScriptRunRepository["Service"];

export class RecordedScriptRuns extends Context.Service<
	RecordedScriptRuns,
	Effect.Effect<ReadonlyArray<RecordedScriptRunCall>>
>()(
	"@ryot-app/kernel-backend/modules/scripts/history/repository.test-support/RecordedScriptRuns",
) {}

/** Records the workflow runs a body starts and finishes, without a database. */
export const recordedScriptRunsLayer = Layer.effectContext(
	Effect.gen(function* () {
		const calls = yield* Ref.make<ReadonlyArray<RecordedScriptRunCall>>([]);
		const record = (call: RecordedScriptRunCall) => Ref.update(calls, (all) => [...all, call]);
		const repository = yield* Layer.build(
			Layer.mock(ScriptRunRepository)({
				startWorkflow: (run) => record({ run, type: "start" }),
				finishWorkflow: (id, status, outcome) => record({ id, status, outcome, type: "finish" }),
			}),
		);
		return Context.add(repository, RecordedScriptRuns, Ref.get(calls));
	}),
);
