import {
	compareVersions,
	formatVersion,
	type Version,
	WORKSPACE_VERSION,
} from "@ryot-io/contract/modules/system/version";

const isWorkspaceRelease = (release: Version) => formatVersion(release) === WORKSPACE_VERSION;

/**
 * The release a server running `running` must reach to restore a backup that `written` exported.
 * Only a backup whose release is newer blocks, and only when both are versions: a checkout's `0.0.0`
 * or a value that is not a version on either side never does.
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
