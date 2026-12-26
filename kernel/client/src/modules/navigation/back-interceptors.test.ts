import { describe, expect, it } from "bun:test";

import { createBackInterceptors } from "#/modules/navigation/back-interceptors";

describe("createBackInterceptors", () => {
	it("lets the most recently registered interceptor consume the press first", () => {
		const calls: Array<string> = [];
		const interceptors = createBackInterceptors();
		interceptors.register(() => {
			calls.push("outer");
			return true;
		});
		interceptors.register(() => {
			calls.push("inner");
			return true;
		});

		expect(interceptors.run()).toBe(true);
		expect(calls).toEqual(["inner"]);
	});

	it("continues past an interceptor that declines the press", () => {
		const calls: Array<string> = [];
		const interceptors = createBackInterceptors();
		interceptors.register(() => {
			calls.push("outer");
			return true;
		});
		interceptors.register(() => {
			calls.push("inner");
			return false;
		});

		expect(interceptors.run()).toBe(true);
		expect(calls).toEqual(["inner", "outer"]);
	});

	it("stops calling an interceptor once it is unregistered", () => {
		let calls = 0;
		const interceptors = createBackInterceptors();
		const unregister = interceptors.register(() => {
			calls += 1;
			return true;
		});

		unregister();

		expect(interceptors.run()).toBe(false);
		expect(calls).toBe(0);
	});

	it("lets a step back close one overlay, and an app's own step or an overlay's own entry through", () => {
		const steps: string[] = [];
		const interceptors = createBackInterceptors();
		const back = () => {
			steps.push("back");
			expect(interceptors.stopsStepBack()).toBe(false);
		};
		const close = interceptors.register(() => {
			close();
			return true;
		});
		expect(interceptors.stopsStepBack()).toBe(true);
		expect(interceptors.stopsStepBack()).toBe(false);

		interceptors.register(() => {
			interceptors.leave(back);
			return true;
		});
		expect(interceptors.stopsStepBack()).toBe(false);
		expect(steps).toEqual([]);

		expect(interceptors.run()).toBe(true);
		interceptors.leave(back);
		expect(steps).toEqual(["back", "back"]);
	});

	it("still makes the app's next step back after an overlay fails to close", () => {
		const steps: string[] = [];
		const interceptors = createBackInterceptors();
		const remove = interceptors.register(() => {
			interceptors.leave(() => steps.push("failed"));
			throw new Error("Could not close");
		});
		expect(() => interceptors.stopsStepBack()).toThrow("Could not close");
		remove();

		interceptors.register(() => true);
		expect(interceptors.stopsStepBack()).toBe(true);
		interceptors.leave(() => steps.push("back"));
		expect(steps).toEqual(["back"]);
	});

	it("runs kernel overlays before iframe overlays regardless of registration order", () => {
		const calls: string[] = [];
		const interceptors = createBackInterceptors();
		interceptors.register(() => (calls.push("kernel"), true));
		interceptors.register(() => (calls.push("iframe"), true), { priority: "iframe" });

		expect(interceptors.run()).toBe(true);
		expect(calls).toEqual(["kernel"]);
	});
});
