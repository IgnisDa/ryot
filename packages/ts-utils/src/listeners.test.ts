import { describe, expect, it } from "bun:test";

import { createListeners } from "./listeners";

describe("createListeners", () => {
	it("notifies current subscribers with the arguments, until they unsubscribe or are cleared", () => {
		const listeners = createListeners<[number]>();
		const received: string[] = [];
		const unsubscribe = listeners.subscribe((value) => received.push(`first:${value}`));
		listeners.subscribe((value) => received.push(`second:${value}`));
		listeners.notify(1);
		unsubscribe();
		listeners.notify(2);
		listeners.clear();
		listeners.notify(3);
		expect(received).toEqual(["first:1", "second:1", "second:2"]);
	});
});
