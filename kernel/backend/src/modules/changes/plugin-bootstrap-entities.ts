import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { AutomationExecutionId } from "@ryot-io/contract/schema/brands";
import { DateTime, Effect, Layer } from "effect";

import { unexpected } from "#lib/domain/logged-rejection";
import { lifecycleActor, rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import {
	PluginBootstrapEntities,
	type PluginBootstrapEntitiesInput,
} from "#modules/plugins/installations/bootstrap-entities";

import { ChangeSets } from "./service";

export const PluginBootstrapEntitiesLive = Layer.effect(
	PluginBootstrapEntities,
	Effect.gen(function* () {
		const changes = yield* ChangeSets;
		const ensure = Effect.fn("PluginBootstrapEntities.ensure")(
			function* (input: PluginBootstrapEntitiesInput) {
				const { initiator } = lifecycleActor({ userId: input.userId });
				yield* changes.commit(
					{ entities: { ensures: input.entities } },
					{
						writeContext: null,
						...rootLifecycleCommand({
							initiator,
							lane: "background",
							source: "bootstrap",
							accountUserId: input.accountUserId,
							executionId: AutomationExecutionId.make(input.executionId),
							itemIdentity: `bootstrap:${input.installationId}:${input.entrySlug}`,
							occurredAt: DateTime.formatIso(DateTime.makeUnsafe(input.installedAt)),
						}),
					},
					{
						writer: {
							kind: "kernel",
							actorUserId: input.userId,
							scopeUserId: input.userId,
							owner: definitionOwner(input.pluginId),
						},
					},
				);
			},
			Effect.tapError((error) => Effect.logError("Plugin user bootstrap entities failed", error)),
			Effect.mapError(unexpected),
		);
		return { ensure };
	}),
);
