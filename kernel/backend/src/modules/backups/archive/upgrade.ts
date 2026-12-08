import { versionCompatibility } from "@ryot-io/contract/modules/system/version";

import type { ArchiveSectionPath } from "./schemas";

/**
 * The release Ryot `running` must reach to restore a backup that Ryot `written` exported: the
 * writing release when it is newer, by the plugin compatibility rule. A backup never needs a
 * rebuild, so one from an earlier major, or from a server whose release is not a version, restores.
 */
export const requiredArchiveRelease = (written: string, running: string) => {
	const compatibility = versionCompatibility(written, running);
	return compatibility.code === "ryot-upgrade-required" ? compatibility.release : undefined;
};

/**
 * Brings an archived JSON value that Ryot `release` wrote to the current archive shape, before it is
 * validated. Every release writes the current shape, so nothing changes yet. Embedded plugin
 * manifests are upgraded by their own step, keyed on the release that built the plugin.
 */
export const upgradeArchiveValue = (
	_release: string,
	_path: "manifest.json" | ArchiveSectionPath,
	value: unknown,
) => value;
