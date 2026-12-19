import { expect } from "bun:test";

import {
	AssistantConversationId,
	AssistantTurnId,
	PluginPackageId,
} from "@ryot-io/contract/schema/brands";
import { testCatalog } from "@ryot-io/plugin-client-sdk/testing";
import type { AssistantTranscriptTurn } from "@ryot-io/ryotql-recipes/assistant";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { screen } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { makeAssistantApi } from "#/api/ports.test-layer";
import { mountHostedTestScreen } from "#/host-screen.test-support";

import { AssistantTurn } from "./turn";

const review = {
	impact: [],
	changes: [],
	baseCatalogs: {},
	catalogs: { en: testCatalog("unused", { "plugin.name": "Whiskey Shelf" }).catalog },
	metadata: {
		icon: "puzzle",
		version: "1.0.0",
		name: { key: "plugin.name" },
		description: { key: "plugin.description" },
		packageId: PluginPackageId.make("pushed/whiskey"),
	},
};

const finishedTurn = (
	installedWithoutHome: AssistantTranscriptTurn["installedWithoutHome"],
): AssistantTranscriptTurn => ({
	queued: [],
	entries: [],
	failure: null,
	partial: false,
	status: "completed",
	installedWithoutHome,
	prompt: "Set up a whiskey shelf",
	id: AssistantTurnId.make("turn"),
	createdAt: "2026-12-01T10:00:00.000Z",
	completedAt: "2026-12-01T10:00:20.000Z",
});

const mountTurn = (turn: AssistantTranscriptTurn) =>
	mountHostedTestScreen(
		<AssistantTurn
			turn={turn}
			catalog={[]}
			disabled={false}
			conversationId={AssistantConversationId.make("conversation")}
		/>,
		{ layer: makeAssistantApi(), query: () => Effect.succeed({ data: {} }) },
	);

it.live(
	"says the plugin is installed when its Home changes were declined",
	() =>
		Effect.gen(function* () {
			const view = mountTurn(finishedTurn({ review, reason: "declined" }));
			try {
				const notice = yield* Effect.promise(() => screen.findByRole("status"));
				expect(notice.textContent).toBe(
					"Whiskey Shelf is installed, without the Home changes you declined.",
				);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"says the plugin is installed when Ryo couldn't change Home",
	() =>
		Effect.gen(function* () {
			const view = mountTurn(finishedTurn({ review, reason: "failed" }));
			try {
				const notice = yield* Effect.promise(() => screen.findByRole("status"));
				expect(notice.textContent).toBe(
					"Whiskey Shelf is installed, but Ryo couldn't change Home. Ask Ryo to try again.",
				);
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);

it.live(
	"adds nothing when the turn installed nothing or Home changed",
	() =>
		Effect.gen(function* () {
			const view = mountTurn(finishedTurn(null));
			try {
				expect(
					yield* Effect.promise(() => screen.findByText("Set up a whiskey shelf")),
				).toBeDefined();
				expect(screen.queryByText(/is installed/)).toBeNull();
			} finally {
				yield* Effect.promise(view.dispose);
			}
		}),
	testTimeout,
);
