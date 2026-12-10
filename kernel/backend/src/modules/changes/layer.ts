import { DbError } from "@ryot-io/contract/errors";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { AutomationExecutionId } from "@ryot-io/contract/schema/brands";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { generateId } from "better-auth";
import { DateTime, Effect, Layer, Schema } from "effect";

import { LifecycleServicesLive, SignalEmissionServiceLive } from "#modules/automations/layer";
import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { FoldMarks } from "#modules/derived-values/marks";
import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { EntitiesService } from "#modules/entities/service";
import { EntityUserDataServiceLive } from "#modules/entities/user-data/layer";
import { DomainWriteChecksLive } from "#modules/entities/write-context";
import { EventMutationsLive } from "#modules/events/layer";
import { EventsRepository } from "#modules/events/repository";
import { NotificationsServiceLive } from "#modules/notifications/layer";
import {
	type PluginActivationRetirement,
	PluginActivationRetirements,
} from "#modules/plugins/activations/retirements";
import { PluginUserSettingsWriterLive } from "#modules/plugins/preferences/user-settings-writer";
import { RelationshipsServiceLive } from "#modules/relationships/layer";
import { SandboxRepository } from "#modules/scripts/registry/repository";

import { kernelWriter } from "./changes";
import { PluginBootstrapEntitiesLive } from "./plugin-bootstrap-entities";
import { ScriptChangesLayer } from "./script-changes";
import { type ChangeSetError, ChangeSetFailure, ChangeSets } from "./service";

export const ChangeSetsLive = ChangeSets.layer.pipe(
	Layer.provide(EntitiesService.layer),
	Layer.provide(
		Layer.mergeAll(
			EntitiesRepositoryLive,
			EnrichmentRequests.layer,
			DomainWriteChecksLive,
			EntityUserDataServiceLive,
			EventMutationsLive,
			EventsRepository.layer,
			RelationshipsServiceLive,
			LifecycleServicesLive,
			SignalEmissionServiceLive,
			NotificationsServiceLive,
			FoldMarks.layer,
			SandboxRepository.layer,
			PluginUserSettingsWriterLive,
		),
	),
);

export const ScriptChangesLive = ScriptChangesLayer.pipe(Layer.provide(ChangeSetsLive));

export const PluginBootstrapEntitiesRuntimeLive = PluginBootstrapEntitiesLive.pipe(
	Layer.provide(ChangeSetsLive),
);

const isChangeSetFailure = Schema.is(ChangeSetFailure);

/** Applies an activation's retirements as one kernel commit owned by the plugin, as its owner. */
export const PluginActivationRetirementsLive = Layer.effect(
	PluginActivationRetirements,
	Effect.gen(function* () {
		const changes = yield* ChangeSets;
		const commit = <CheckError, WrittenError>(
			input: PluginActivationRetirement<CheckError, WrittenError>,
		) =>
			Effect.gen(function* () {
				yield* changes.commit<CheckError | WrittenError>(
					{ retirements: { base: input.base, impacts: input.impacts, manifest: input.manifest } },
					{
						...rootLifecycleCommand({
							source: "api",
							lane: "interactive",
							accountUserId: input.userId,
							initiator: { kind: "user", id: input.userId },
							itemIdentity: `plugin-activation:${input.pluginId}`,
							executionId: AutomationExecutionId.make(generateId()),
							occurredAt: IsoUtcString.make((yield* DateTime.nowAsDate).toISOString()),
						}),
						writeContext: null,
					},
					{
						writer: kernelWriter(input.userId, definitionOwner(input.pluginId)),
						precondition: {
							lock: () => input.lock,
							check: () => input.check,
							written: () => input.written,
						},
					},
				);
			}).pipe(
				Effect.catchIf(
					(error): error is Exclude<ChangeSetError, DbError> =>
						!(error instanceof DbError) && isChangeSetFailure(error),
					(error) =>
						Effect.fail(
							new DbError({ message: `Plugin activation retirements failed: ${error._tag}` }),
						),
				),
			);
		return { commit };
	}),
);

export const PluginActivationRetirementsRuntimeLive = PluginActivationRetirementsLive.pipe(
	Layer.provide(ChangeSetsLive),
);
