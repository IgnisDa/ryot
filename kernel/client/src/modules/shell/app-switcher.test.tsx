import { describe, expect } from "bun:test";

import type { AppProfile } from "@ryot-io/contract/modules/applications/profiles";
import { it } from "@voila.dev/effect-bun-test";

import { resolveActiveApp } from "#/modules/shell/app-switcher";

const app = (id: string, name: string, isDefault = false): AppProfile => ({
	id,
	name,
	isDefault,
	revision: 1,
	start: "home",
	readOnly: false,
	theme: "inherit",
});

const personal = app("personal", "Personal", true);
const work = app("work", "Work");
const retry = () => undefined;

describe("resolveActiveApp", () => {
	const loaded = { refetch: retry, status: "success", data: { apps: [personal, work] } };

	it("reports a deleted selection and a failed lookup for a selection as missing", () => {
		expect(resolveActiveApp("gone", loaded)).toEqual({ status: "missing" });
		const failed = { refetch: retry, status: "error", data: undefined };
		expect(resolveActiveApp("gone", failed)).toEqual({ status: "missing" });
		expect(resolveActiveApp(null, failed)).toEqual({ retry, status: "error" });
		expect(resolveActiveApp(null, { refetch: retry, data: undefined, status: "pending" })).toEqual({
			status: "loading",
		});
	});
});
