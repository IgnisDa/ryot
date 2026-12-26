import { expect, test } from "bun:test";

import { OAUTH_BROWSER_EXTENSION_REDIRECT_URIS } from "@ryot-io/contract/oauth";

import { chromeKey, firefoxId } from "./identity";

test("signs in at the addresses servers accept", () => {
	const chromeId = new Bun.CryptoHasher("sha256")
		.update(Buffer.from(chromeKey, "base64"))
		.digest("hex")
		.slice(0, 32)
		.replaceAll(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
	const firefoxHost = new Bun.CryptoHasher("sha1").update(firefoxId).digest("hex");
	const accepted: ReadonlyArray<string> = OAUTH_BROWSER_EXTENSION_REDIRECT_URIS;
	expect(accepted).toEqual([
		`https://${chromeId}.chromiumapp.org/`,
		`https://${firefoxHost}.extensions.allizom.org/`,
	]);
});
