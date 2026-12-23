import { compareCodeUnits } from "@ryot-io/ts-utils/order";

export type Version = {
	readonly major: number;
	readonly minor: number;
	readonly patch: number;
	readonly prerelease: string | undefined;
};

/** The version every workspace has in a Ryot checkout; archives built there record it. */
export const WORKSPACE_VERSION = "0.0.0";

export const buildVersion = (configured: string | undefined) => {
	const version = configured?.trim();
	return version === undefined || version === "" ? WORKSPACE_VERSION : version;
};

const core = String.raw`(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)`;
const versionPattern = new RegExp(String.raw`^v?${core}(?:-([0-9A-Za-z.-]+))?$`);
const describedPattern = new RegExp(
	String.raw`^v${core}(?:-([0-9A-Za-z.-]+?))?-(\d+)-g([0-9a-f]+)$`,
);

/**
 * Reads a version (`11.0.0`, `v11.1.0-beta.1`, `11.0.1-develop.5.gabc`) or the `git describe` of a
 * build after a release tag (`v11.0.0-5-gabc`), which is the develop release published from that
 * commit: the next patch after a stable tag (`11.0.1-develop.5.gabc`), or the prerelease extended
 * after a prerelease tag (`11.1.0-beta.1.develop.5.gabc`), so it orders after that prerelease and
 * before the next one. A checkout's `-dirty` suffix is ignored.
 */
export const parseVersion = (input: string): Version | undefined => {
	const value = input.endsWith("-dirty") ? input.slice(0, -"-dirty".length) : input;
	const described = describedPattern.exec(value);
	if (described !== null) {
		const [, major, minor, patch, prerelease, commits, commit] = described;
		const develop = `develop.${commits}.g${commit}`;
		return {
			major: Number(major),
			minor: Number(minor),
			patch: Number(patch) + (prerelease === undefined ? 1 : 0),
			prerelease: prerelease === undefined ? develop : `${prerelease}.${develop}`,
		};
	}
	const match = versionPattern.exec(value);
	if (match === null) {
		return undefined;
	}
	const [, major, minor, patch, prerelease] = match;
	return { prerelease, major: Number(major), minor: Number(minor), patch: Number(patch) };
};

export const formatVersion = ({ major, minor, patch, prerelease }: Version) =>
	`${major}.${minor}.${patch}${prerelease === undefined ? "" : `-${prerelease}`}`;

const developIdentifier = "develop";

/** Whether a version is a develop build (`11.0.1-develop.5.gabc`, `11.1.0-beta.1.develop.3.gabc`). */
export const isDevelopVersion = (version: Version) =>
	version.prerelease?.split(".").includes(developIdentifier) ?? false;

const precedenceIdentifiers = (prerelease: string) => {
	const identifiers = prerelease.split(".");
	const develop = identifiers.indexOf(developIdentifier);
	return develop === -1 ? identifiers : identifiers.slice(0, develop + 2);
};

const compareIdentifiers = (left: string, right: string) => {
	const leftNumber = /^\d+$/.test(left) ? Number(left) : undefined;
	const rightNumber = /^\d+$/.test(right) ? Number(right) : undefined;
	if (leftNumber !== undefined && rightNumber !== undefined) {
		return leftNumber - rightNumber;
	}
	if (leftNumber !== undefined || rightNumber !== undefined) {
		return leftNumber === undefined ? 1 : -1;
	}
	return compareCodeUnits(left, right);
};

/** Orders versions by semantic version precedence, ignoring the commit a develop version names. */
export const compareVersions = (left: Version, right: Version) => {
	const cores = left.major - right.major || left.minor - right.minor || left.patch - right.patch;
	if (cores !== 0 || left.prerelease === right.prerelease) {
		return cores;
	}
	if (left.prerelease === undefined || right.prerelease === undefined) {
		return left.prerelease === undefined ? 1 : -1;
	}
	const leftIdentifiers = precedenceIdentifiers(left.prerelease);
	const rightIdentifiers = precedenceIdentifiers(right.prerelease);
	for (let index = 0; index < Math.min(leftIdentifiers.length, rightIdentifiers.length); index++) {
		const compared = compareIdentifiers(
			leftIdentifiers[index] ?? "",
			rightIdentifiers[index] ?? "",
		);
		if (compared !== 0) {
			return compared;
		}
	}
	return leftIdentifiers.length - rightIdentifiers.length;
};

/**
 * The oldest client release a server running `release` supports: every build of its major,
 * prereleases included. A server that doesn't know its release supports every client.
 */
export const minimumClientVersion = (release: string) =>
	formatVersion({ minor: 0, patch: 0, prerelease: "0", major: parseVersion(release)?.major ?? 0 });

export type VersionCompatibility =
	| { readonly code: "compatible" }
	| { readonly code: "rebuild-required" }
	| { readonly release: string; readonly code: "ryot-upgrade-required" };

export const isWorkspaceVersion = (version: Version) =>
	formatVersion(version) === WORKSPACE_VERSION;

/**
 * Whether code built with Ryot `built` runs on Ryot `running`: the same major and not newer. A newer
 * build needs Ryot `built` or later; one from an earlier major needs a rebuild. A running release
 * that is a checkout's workspace version or no version at all (a server that doesn't know its
 * release) runs everything; a build from a checkout runs only there.
 */
export const versionCompatibility = (built: string, running: string): VersionCompatibility => {
	const builtVersion = parseVersion(built);
	if (builtVersion === undefined) {
		return { code: "rebuild-required" };
	}
	const runningVersion = parseVersion(running);
	if (runningVersion === undefined || isWorkspaceVersion(runningVersion)) {
		return { code: "compatible" };
	}
	if (isWorkspaceVersion(builtVersion)) {
		return { code: "rebuild-required" };
	}
	if (compareVersions(builtVersion, runningVersion) > 0) {
		return { code: "ryot-upgrade-required", release: formatVersion(builtVersion) };
	}
	return builtVersion.major === runningVersion.major
		? { code: "compatible" }
		: { code: "rebuild-required" };
};
