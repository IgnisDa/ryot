import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import { EntitySchemaSlug } from "@ryot-io/contract/schema/brands";
import { Effect } from "effect";

import {
	findEntityIdByName,
	getConnectedApps,
	listEventsForEntity,
	listImportedEntityNames,
	pollUntil,
} from "~/fixtures/kernel";
import { createBrowserIntegrationUser } from "~/fixtures/kernel/browser-integrations";
import { requirePresent } from "~/support/assertions";
import {
	allowIntegration,
	connectExtension,
	expireExtensionAccess,
	openConnectedExtension,
	pauseVideo,
	playVideo,
	startVideoWebsites,
} from "~/support/browser-extension";
import { expect, it } from "~/support/effect-test";
import { startIsolatedApiServer } from "~/support/isolated-harness";
import { startApiProcess } from "~/support/provisioning";

it.live("keeps what it saw while the server was away and sends it once", () =>
	Effect.gen(function* () {
		const server = yield* startIsolatedApiServer({ label: "Browser extension recovery" });
		const user = yield* createBrowserIntegrationUser(["playback"], server.target);
		const at = yield* startVideoWebsites;
		const { setup, browser } = yield* openConnectedExtension(user, server.target);
		yield* allowIntegration(setup, "Browser playback");
		const page = yield* browser.newPage;
		const address = at("films", "/watch?title=Moonrise");
		yield* page.goto(address);
		yield* playVideo(page);
		yield* pollUntil(
			"the video to be recorded",
			listImportedEntityNames(user.client, "web-page").pipe(
				Effect.map((names) => (names.includes(address) ? names : null)),
			),
		);

		yield* Effect.sync(() => server.apiProcess.kill("SIGTERM"));
		yield* Effect.promise(() => server.apiProcess.exited);
		yield* pauseVideo(page);
		yield* setup.getByText("Can't reach your server").waitFor();
		yield* startApiProcess(server.env, "Browser extension recovery restarted");

		const entityId = yield* findEntityIdByName(user.client, {
			name: address,
			entitySchema: {
				owner: definitionOwner(user.pluginId),
				slug: EntitySchemaSlug.make("web-page"),
			},
		});
		const events = yield* pollUntil(
			"the pause to be recorded",
			listEventsForEntity(user.client, entityId, undefined, 20).pipe(
				Effect.map((recorded) => (recorded.length >= 2 ? recorded : null)),
			),
		);
		yield* setup.getByText("Can't reach your server").waitFor({ state: "hidden" });
		expect(events).toHaveLength(2);
		expect(new Set(events.map(({ properties }) => properties["interval"])).size).toBe(1);
	}),
);

it.live("asks to sign in again after its access was removed and keeps what was allowed", () =>
	Effect.gen(function* () {
		const user = yield* createBrowserIntegrationUser(["playback"]);
		const at = yield* startVideoWebsites;
		const { setup, browser } = yield* openConnectedExtension(user);
		yield* allowIntegration(setup, "Browser playback");

		const { items } = yield* getConnectedApps(user.client);
		const app = requirePresent(items[0], "Expected the extension among the connected apps");
		expect(app.lastUsedAt).not.toBeNull();
		yield* user.client.call((api) =>
			api.account.revokeConnectedApp({ params: { connectedAppId: app.id } }),
		);
		yield* expireExtensionAccess(setup);
		const page = yield* browser.newPage;
		const address = at("films", "/watch?title=Moonrise");
		yield* page.goto(address);
		yield* playVideo(page);
		yield* setup.getByText("This browser was signed out of Ryot.").waitFor();

		yield* connectExtension(browser, setup, null);
		yield* setup.getByRole("button", { name: "Stop allowing" }).waitFor();
		yield* pollUntil(
			"the video to be recorded after signing in again",
			listImportedEntityNames(user.client, "web-page").pipe(
				Effect.map((names) => (names.includes(address) ? names : null)),
			),
		);
	}),
);
