import { expect } from "bun:test";

import type { PluginHttpRateLimit } from "@ryot-io/contract/modules/plugins/manifest/http";
import {
	definitionKey,
	definitionOwner,
	identityTupleKey,
} from "@ryot-io/contract/modules/plugins/references";
import { it } from "@voila.dev/effect-bun-test";

import { buildHttpRateLimitLookups } from "./http-rate-limits";

const declaration = {
	requests: 10,
	intervalMs: 1_000,
	key: "catalog.shared",
	origins: ["https://two.example.com", "https://one.example.com"],
} satisfies PluginHttpRateLimit;

it("rejects conflicting keys within an owner and quotas at a shared origin", () => {
	const cases = [
		{
			ownerId: "first",
			expected: /Conflicting HTTP rate limit key 'catalog\.shared'/,
			second: { ...declaration, requests: 11, origins: ["https://other.example.com"] },
		},
		{
			ownerId: "second",
			expected: /Conflicting HTTP rate limit origin 'https:\/\/one\.example\.com'/,
			second: {
				...declaration,
				requests: 11,
				key: "catalog.other",
				origins: ["https://one.example.com"],
			},
		},
	];

	for (const { second, ownerId, expected } of cases) {
		expect(() =>
			buildHttpRateLimitLookups([
				{ packageId: "test/first", httpRateLimits: [declaration], owner: definitionOwner("first") },
				{ packageId: "test/second", httpRateLimits: [second], owner: definitionOwner(ownerId) },
			]),
		).toThrow(expected);
	}
});

it("allows independent local labels while sharing compatible origin quotas", () => {
	const lookups = buildHttpRateLimitLookups([
		{ packageId: "test/first", httpRateLimits: [declaration], owner: definitionOwner("first") },
		{
			packageId: "test/second",
			owner: definitionOwner("second"),
			httpRateLimits: [{ ...declaration, key: "other", origins: ["https://one.example.com"] }],
		},
	]);
	expect(
		lookups.byKey[definitionKey("http-rate-limit", definitionOwner("first"), declaration.key)]
			?.hash,
	).toBe(lookups.byKey[definitionKey("http-rate-limit", definitionOwner("second"), "other")]?.hash);
	expect(lookups.byOrigin["https://one.example.com"]?.declaration.key).toBe(
		identityTupleKey("http-origin", "https://one.example.com"),
	);
	const firstOnly = buildHttpRateLimitLookups([
		{ packageId: "test/first", httpRateLimits: [declaration], owner: definitionOwner("first") },
	]);
	expect(lookups.byOrigin["https://one.example.com"]).toEqual(
		firstOnly.byOrigin["https://one.example.com"],
	);
});
