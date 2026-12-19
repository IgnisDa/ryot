import { expect, it } from "bun:test";

import { foldSubjectRows } from "./fold-events";

it("groups a row under its session and its own entity when both are read", () => {
	const row = { id: "event", foldEntitySubject: "entity", foldSessionSubject: "session" };
	expect([...foldSubjectRows(["entity", "session", "empty"], [row])]).toEqual([
		["entity", [{ id: "event" }]],
		["session", [{ id: "event" }]],
		["empty", []],
	]);
	expect([...foldSubjectRows(["session"], [row])]).toEqual([["session", [{ id: "event" }]]]);
});

it("groups a row once when its session and its entity are the same subject", () => {
	const row = { id: "event", foldEntitySubject: "entity", foldSessionSubject: "entity" };
	expect([...foldSubjectRows(["entity"], [row])]).toEqual([["entity", [{ id: "event" }]]]);
});
