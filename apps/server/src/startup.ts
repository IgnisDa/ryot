import { BunRuntime, BunServices } from "@effect/platform-bun";
import {
	MigrationDatabaseLive,
	MigrationInfrastructureLive,
	ObservabilityProvidedLive,
	type RuntimeServerLive,
	SchemaMigrationLive,
} from "@ryot-io/kernel-backend/boot/layers";
import { InternalOAuthProvisioningLive } from "@ryot-io/kernel-backend/modules/accounts/auth/layer";
import { SystemPluginIngestionLive } from "@ryot-io/kernel-backend/modules/plugins/layer";
import { RYOT_VERSION } from "@ryot-io/kernel-backend/platform/build-info";
import { DatabaseOwner } from "@ryot-io/kernel-backend/platform/db/ownership";
import { Config, ConfigProvider, Effect, Layer } from "effect";

import { GamePlaythroughCutoverLive } from "./migrations/game-playthrough-cutover";
import { LegacyHistoryHandoffLive } from "./migrations/history-handoff";
import {
	LegacyBulkLoadRestoreLive,
	LegacyDataMigrationLive,
	LegacyTableRenameLive,
} from "./migrations/layers";
import { MediaArtworkCutoverLive } from "./migrations/media-artwork-cutover";
import {
	MediaCopyCutoverLive,
	MoveMediaInventorySettingsLive,
} from "./migrations/media-copy-cutover";

const SchemaReadyLive = LegacyTableRenameLive.pipe(
	Layer.flatMap(() => MoveMediaInventorySettingsLive),
	Layer.flatMap(() => SchemaMigrationLive),
	Layer.provide(MigrationDatabaseLive),
);

const MigrationSequenceLive = InternalOAuthProvisioningLive.pipe(
	Layer.flatMap(() => SystemPluginIngestionLive),
	Layer.flatMap(() => LegacyDataMigrationLive),
	Layer.flatMap(() => MediaCopyCutoverLive),
	Layer.flatMap(() => MediaArtworkCutoverLive),
	Layer.flatMap(() => GamePlaythroughCutoverLive),
	Layer.flatMap(() => LegacyBulkLoadRestoreLive),
);

const startupLayer = (runtimeServer: typeof RuntimeServerLive) =>
	Layer.effectDiscard(
		Effect.gen(function* () {
			yield* Effect.logInfo(`starting server ${RYOT_VERSION}`);
			const migrationOnly = yield* Config.Boolean("RUN_MIGRATION_ONLY").pipe(
				Config.withDefault(false),
			);
			// Handed-off legacy history is admitted once the runtime has registered the import workflows.
			const app = MigrationSequenceLive.pipe(
				Layer.flatMap(() => runtimeServer),
				Layer.flatMap(() => LegacyHistoryHandoffLive),
			);
			const layer = SchemaReadyLive.pipe(
				Layer.flatMap(() =>
					(migrationOnly ? MigrationSequenceLive : app).pipe(
						Layer.provide(MigrationInfrastructureLive),
					),
				),
				Layer.provide(ObservabilityProvidedLive),
			);
			const owner = yield* DatabaseOwner;
			const work = migrationOnly ? Layer.build(layer).pipe(Effect.asVoid) : Layer.launch(layer);
			return yield* owner.run(Effect.scoped(work));
		}),
	).pipe(
		Layer.provide(DatabaseOwner.layer.pipe(Layer.provide(MigrationDatabaseLive))),
		Layer.provide(BunServices.layer),
	);

export const runServer = (runtimeServer: typeof RuntimeServerLive) =>
	BunRuntime.runMain(
		Effect.scoped(Layer.build(startupLayer(runtimeServer))).pipe(
			Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv()),
		),
	);
