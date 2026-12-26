import { expect, it } from "bun:test";

import { BunCrypto } from "@effect/platform-bun";
import type { SavePage } from "@ryot-io/contract/modules/publishing/schemas";
import { testHttpClientLayer } from "@ryot-io/plugin-client-sdk/testing";
import { Effect, Layer } from "effect";

import { createDraftSession, inserted, isSaved, moved, newSectionId } from "./draft";
import { listDraft } from "./publishing.test-support";

const services = Layer.merge(testHttpClientLayer, BunCrypto.layerSecureRandom);
const titled = (title: string) => ({ ...listDraft, title });

/** A session whose typing pause and saves finish only when the test says so. */
const setup = () => {
	const saves: (typeof SavePage.Type)[] = [];
	const pending: (() => void)[] = [];
	let failure: null | Error = null;
	let pause: undefined | (() => void);
	const session = createDraftSession({
		page: { id: "page", revision: 3, draft: listDraft },
		save: (input) =>
			Effect.suspend(() =>
				failure
					? Effect.fail(failure)
					: Effect.succeed({ page: "page", revision: 3 + saves.push(input) }),
			),
		schedule: {
			after: (_delay, run) => {
				pause = run;
				return () => {
					pause = undefined;
				};
			},
			run: (work, onExit) => {
				pending.push(() => {
					Effect.runSync(Effect.provide(work, services));
					onExit();
				});
				return () => undefined;
			},
		},
	});
	return {
		session,
		finishTyping: () => pause?.(),
		answer: () => pending.shift()?.(),
		fail: (error: null | Error) => {
			failure = error;
		},
		sent: () => saves.map(({ page, draft }) => [draft.title, page?.revision]),
	};
};

it("saves one thing at a time and ends with the last words", () => {
	const { sent, answer, session } = setup();
	session.edit(titled("One"));
	session.edit(titled("Two"));
	session.edit(titled("Three"));
	expect(isSaved(session.current())).toBe(false);
	answer();
	expect(sent()).toEqual([["One", 3]]);
	answer();
	expect(sent()).toEqual([
		["One", 3],
		["Three", 4],
	]);
	expect(isSaved(session.current())).toBe(true);
	expect(session.current().revision).toBe(5);
});

it("waits for a pause in typing, and saves without the spaces left over", () => {
	const { sent, answer, session, finishTyping } = setup();
	session.edit(titled("Winter "), true);
	session.edit(titled("Winter reading "), true);
	answer();
	expect(sent()).toEqual([]);
	finishTyping();
	answer();
	expect(sent()).toEqual([["Winter reading", 3]]);
	expect(session.current().draft.title).toBe("Winter reading ");
	expect(isSaved(session.current())).toBe(true);
	session.edit(titled("Winter reading  "), true);
	finishTyping();
	answer();
	expect(sent()).toHaveLength(1);
});

it("keeps what was written after a failed save and sends it again when asked", () => {
	const { fail, sent, answer, session } = setup();
	fail(new Error("offline"));
	session.edit(titled("Kept"));
	answer();
	expect(session.current().error?.message).toBe("offline");
	expect(isSaved(session.current())).toBe(false);
	fail(null);
	session.flush();
	answer();
	expect(session.current().error).toBeNull();
	expect(sent()).toEqual([["Kept", 3]]);
});

it("moves and inserts sections under an ID no other one has", () => {
	expect(moved(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
	expect(inserted(["a", "b"], 1, "new")).toEqual(["a", "new", "b"]);
	expect(
		newSectionId([
			{ kind: "text", id: "section-2" },
			{ kind: "text", id: "section-3" },
		]),
	).toBe("section-4");
});
