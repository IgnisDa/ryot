import { releaseIntroName } from "@ryot-io/release-notes/release";

import { sourcePaths, tagExists } from "./repository.js";

const untagged = sourcePaths(`releases/*/${releaseIntroName}`)
	.map((path) => `v${path.split("/")[1] ?? ""}`)
	.filter((tag) => !tagExists(tag));
if (untagged.length > 1) {
	throw new Error(`Only one release can wait for its tag; ${untagged.join(", ")} have none.`);
}
console.log(`tag=${untagged.join("")}`);
