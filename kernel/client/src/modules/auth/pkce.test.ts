import { describe, expect, it } from "bun:test";

import { encodeBase64Url } from "@ryot-io/ts-utils/bytes";
import { Effect } from "effect";

import { deriveCodeChallenge, generateOAuthRandomValue } from "#/modules/auth/pkce";

describe("OAuth PKCE", () => {
	it("uses unpadded URL-safe base64", () => {
		expect(encodeBase64Url(new Uint8Array([251, 255, 239]))).toBe("-__v");
		expect(generateOAuthRandomValue()).toMatch(/^[A-Za-z0-9_-]{43}$/);
	});

	it("derives the RFC 7636 S256 challenge", () =>
		Effect.runPromise(
			Effect.map(deriveCodeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), (challenge) =>
				expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"),
			),
		));

	it("derives the same challenge without WebCrypto, as on a plain-HTTP origin", () => {
		const secure = globalThis.crypto;
		Object.defineProperty(globalThis, "crypto", {
			configurable: true,
			value: { subtle: undefined, getRandomValues: secure.getRandomValues.bind(secure) },
		});
		return Effect.runPromise(
			Effect.map(
				deriveCodeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
				(challenge) => {
					expect(globalThis.crypto.subtle).toBeUndefined();
					expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
					expect(generateOAuthRandomValue()).toMatch(/^[A-Za-z0-9_-]{43}$/);
				},
			).pipe(
				Effect.ensuring(
					Effect.sync(() => {
						Object.defineProperty(globalThis, "crypto", { value: secure, configurable: true });
					}),
				),
			),
		);
	});
});
