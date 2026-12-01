import { AuthRepository } from "@ryot-app/kernel-backend/modules/accounts/auth/repository";
import { UserBootstrap } from "@ryot-app/kernel-backend/modules/accounts/provisioning/bootstrap";
import { PluginUserBootstrapDispatcher } from "@ryot-app/kernel-backend/modules/accounts/provisioning/plugin-dispatch";
import { FoldMarks } from "@ryot-app/kernel-backend/modules/derived-values/marks";
import { Effect, Layer } from "effect";

import { restoreBulkLoad } from "./bulk-load";
import { dropLegacyTables } from "./drop-tables";
import { migrateLegacyTables } from "./migrate-data";
import { renameLegacyTables } from "./rename-tables";

export const LegacyBulkLoadRestoreLive = Layer.effectDiscard(restoreBulkLoad);

export const LegacyTableRenameLive = Layer.effectDiscard(
	restoreBulkLoad.pipe(Effect.andThen(renameLegacyTables)),
);

const LegacyUserBootstrapLive = Layer.effect(UserBootstrap, UserBootstrap.make).pipe(
	Layer.provide(
		Layer.succeed(PluginUserBootstrapDispatcher, { dispatchAll: () => Effect.succeed([]) }),
	),
	Layer.provide(AuthRepository.layer),
);

export const LegacyDataMigrationLive = Layer.effectDiscard(
	migrateLegacyTables.pipe(Effect.andThen(dropLegacyTables)),
).pipe(Layer.provide(Layer.merge(LegacyUserBootstrapLive, FoldMarks.layer)));
