import type { AutomationTriggerId } from "@ryot-app/contract/schema/brands";
import { Context, Effect, Layer } from "effect";

import { AutomationRunRepository } from "./run-repository";
import { AutomationTriggerRepository } from "./trigger-repository";

export class AutomationTriggerPayloads extends Context.Service<AutomationTriggerPayloads>()(
	"@ryot-app/kernel-backend/modules/automations/trigger-payloads/AutomationTriggerPayloads",
	{
		make: Effect.gen(function* () {
			const triggers = yield* AutomationTriggerRepository;
			const runs = yield* AutomationRunRepository;
			const erase = Effect.fn("AutomationTriggerPayloads.erase")(function* (
				triggerId: AutomationTriggerId,
				now: Date,
			) {
				yield* triggers.erasePayload(triggerId, now);
				yield* runs.clearHistoryPayloads([triggerId]);
			});
			return { erase };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make).pipe(
		Layer.provide(Layer.merge(AutomationRunRepository.layer, AutomationTriggerRepository.layer)),
	);
}
