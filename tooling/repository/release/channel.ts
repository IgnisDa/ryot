import { parseVersion } from "@ryot-io/contract/modules/system/version";
import { releaseChannel } from "@ryot-io/release-notes/version";

import { git } from "./repository.js";

const [tag = ""] = Bun.argv.slice(2);
const version = parseVersion(tag);
if (!tag.startsWith("v") || version === undefined) {
	throw new Error(
		"Usage: bun tooling/repository/release/channel.ts v<major>.<minor>.<patch>[-<prerelease>]",
	);
}
const { latest, majorLatest } = releaseChannel(version, git("tag", "--list", "v*").split("\n"));
console.log(`latest=${latest}\nmajor-latest=${majorLatest}`);
