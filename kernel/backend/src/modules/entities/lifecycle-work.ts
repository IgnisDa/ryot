import { Effect, Layer } from "effect";

import { LifecycleWork } from "#modules/automations/lifecycle/planning";

import { makePluginMembershipWrites } from "./plugin-memberships";

export const DeclaredLifecycleWorkLive = Layer.effect(
	LifecycleWork,
	Effect.map(makePluginMembershipWrites, (memberships) =>
		LifecycleWork.of({ derive: memberships.derive }),
	),
);
