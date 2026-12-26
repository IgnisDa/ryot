import { expect, it } from "bun:test";

import { foldSubjectRows } from "./fold-events";

it("groups a row once when its session and its entity are the same subject", () => {
	const row = { id: "event", foldEntitySubject: "entity", foldSessionSubject: "entity" };
	expect([...foldSubjectRows(["entity"], [row])]).toEqual([["entity", [{ id: "event" }]]]);
});
