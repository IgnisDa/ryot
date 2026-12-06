import { expect } from "bun:test";

import { UserId } from "@ryot-app/contract/schema/brands";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "../packages/revision.test-support";
import { PluginCatalogVersions } from "./version";

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");

layer(PluginCatalogVersions.layer.pipe(Layer.provideMerge(revisionDatabaseLayer)))((test) => {
	test.effect(
		"changes only the affected user's version when their catalog rows change",
		() =>
			Effect.gen(function* () {
				const versions = yield* PluginCatalogVersions;
				const session = yield* DatabaseSession;
				const installed = yield* installRevisionPackage(revisionPackage("versioned"), owner);
				const initial = yield* versions.forUser(owner);
				const untouched = yield* versions.forUser(recipient);
				expect(yield* versions.forUser(owner)).toBe(initial);

				yield* session.run((db) =>
					db
						.update(tables.pluginInstallation)
						.set({ isHidden: true })
						.where(eq(tables.pluginInstallation.id, installed.installation.id)),
				);
				const hidden = yield* versions.forUser(owner);
				expect(hidden).not.toBe(initial);

				yield* session.run((db) =>
					db
						.insert(tables.savedViewOverride)
						.values({
							sortOrder: 1,
							userId: owner,
							isHidden: true,
							slug: "library",
							pluginId: installed.pluginId,
						}),
				);
				expect(yield* versions.forUser(owner)).not.toBe(hidden);
				expect(yield* versions.forUser(recipient)).toBe(untouched);
			}),
		testTimeout,
	);
});
