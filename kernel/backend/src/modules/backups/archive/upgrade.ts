import {
	compareVersions,
	formatVersion,
	type Version,
	WORKSPACE_VERSION,
} from "@ryot-io/contract/modules/system/version";

import type { ArchiveSectionPath } from "./schemas";

const isWorkspaceRelease = (release: Version) => formatVersion(release) === WORKSPACE_VERSION;

/**
 * The release a server running `running` must reach to restore a backup that `written` exported.
 * Only a backup whose release is newer blocks, and only when both are versions: a checkout's `0.0.0`
 * or a value that is not a version on either side never does. Backups from earlier releases,
 * earlier majors included, restore through `upgradeArchiveValue`.
 */
export const requiredArchiveRelease = (
	written: Version | undefined,
	running: Version | undefined,
) =>
	written === undefined ||
	running === undefined ||
	isWorkspaceRelease(written) ||
	isWorkspaceRelease(running) ||
	compareVersions(written, running) <= 0
		? undefined
		: formatVersion(written);

/**
 * Brings an archived JSON value that `release` wrote (`undefined` when the exporting server's release
 * was not a version) to the current archive shape, before it is validated. Every release writes the
 * current shape, so nothing changes yet. Embedded plugin manifests are upgraded by their own step,
 * keyed on the release that built the plugin.
 */
export const upgradeArchiveValue = (
	_release: Version | undefined,
	_path: "manifest.json" | ArchiveSectionPath,
	value: unknown,
) => value;
