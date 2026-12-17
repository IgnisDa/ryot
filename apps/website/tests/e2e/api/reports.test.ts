import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { webRequest } from "@ryot-io/testing/web-request";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";

import { fromPromise } from "../../../app/server/effect.server";
import { openWebsiteBrowser } from "../support/browser";
import { startWebsite } from "../support/harness";
import { websiteTest } from "../support/test";

websiteTest((test) => {
	test.effect(
		"accepts anonymous reports, restricts review and limits abuse",
		() =>
			Effect.gen(function* () {
				const site = yield* startWebsite();
				const url = new URL("/api/ryo-reports", site.origin);
				const admin = new URL("/admin/reports", site.origin);
				const submit = (body: Record<string, string>) =>
					webRequest(url, {
						method: "POST",
						body: stableStringify(body),
						headers: { "Content-Type": "application/json" },
					});
				const first = yield* submit({ reason: "danger" });
				expect(first.status).toBe(204);
				expect(first.headers.get("Access-Control-Allow-Origin")).toBe("*");
				expect((yield* submit({ reason: "other", model: "private" })).status).toBe(400);
				expect((yield* submit({ reason: "abuse", excerpt: "Selected excerpt" })).status).toBe(204);
				expect((yield* webRequest(admin, { redirect: "manual" })).status).toBe(302);
				expect((yield* webRequest(admin, { method: "POST", redirect: "manual" })).status).toBe(302);
				const browser = yield* openWebsiteBrowser();
				yield* fromPromise(() => browser.goto(admin.href));
				yield* fromPromise(() =>
					browser.getByLabel("Admin access token").fill("test-website-admin-key"),
				);
				yield* fromPromise(() => browser.getByRole("button", { name: "Continue" }).click());
				yield* fromPromise(() => browser.getByText("Selected excerpt").waitFor());
				yield* fromPromise(() => browser.setViewportSize({ width: 390, height: 844 }));
				expect(
					yield* fromPromise(() =>
						browser.evaluate(
							() => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
						),
					),
				).toBe(true);
				yield* fromPromise(() => browser.getByRole("button", { name: "Dismiss" }).first().click());
				yield* fromPromise(() =>
					browser.getByText("Danger", { exact: true }).waitFor({ state: "hidden" }),
				);
				yield* fromPromise(() => browser.reload());
				expect(yield* fromPromise(() => browser.locator('input[name="id"]').count())).toBe(1);
				yield* site.expireReports;
				yield* site.restart;
				expect(yield* site.reportTotals).toEqual([
					{ total: 1, reason: "abuse", outcome: "unreviewed" },
					{ total: 1, reason: "danger", outcome: "dismissed" },
				]);
				expect((yield* submit({ reason: "other", excerpt: "a".repeat(2001) })).status).toBe(400);
				expect((yield* submit({ reason: "other" })).status).toBe(204);
				for (let i = 0; i < 3; i++) {
					expect((yield* submit({ reason: "other" })).status).toBe(204);
				}
				expect((yield* submit({ reason: "other" })).status).toBe(429);
			}),
		testTimeout,
	);
});
