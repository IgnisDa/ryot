import type { Fragment } from "./fragment";

export type Version = {
	readonly major: number;
	readonly minor: number;
	readonly patch: number;
	readonly prerelease: string | undefined;
};

type Bump = "major" | "minor" | "patch";

type ReleaseChannel = {
	readonly npmTag: string;
	readonly latest: boolean;
	readonly majorLatest: boolean;
};

const bumps: ReadonlyArray<Bump> = ["patch", "minor", "major"];

export const parseVersion = (value: string): Version | undefined => {
	const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/.exec(value);
	if (match === null) {
		return undefined;
	}
	const [, major, minor, patch, prerelease] = match;
	return { prerelease, major: Number(major), minor: Number(minor), patch: Number(patch) };
};

export const formatVersion = ({ major, minor, patch, prerelease }: Version) =>
	`${major}.${minor}.${patch}${prerelease === undefined ? "" : `-${prerelease}`}`;

export const compareStable = (left: Version, right: Version) =>
	left.major - right.major || left.minor - right.minor || left.patch - right.patch;

export const requiredBump = (fragments: ReadonlyArray<Pick<Fragment, "kind">>): Bump => {
	if (fragments.some(({ kind }) => kind === "breaking")) {
		return "major";
	}
	return fragments.some(({ kind }) => kind === "feature") ? "minor" : "patch";
};

export const bumpVersion = (version: Version, bump: Bump): Version => ({
	prerelease: undefined,
	patch: bump === "patch" ? version.patch + 1 : 0,
	major: version.major + (bump === "major" ? 1 : 0),
	minor: bump === "major" ? 0 : version.minor + (bump === "minor" ? 1 : 0),
});

export const releaseBumpProblem = (previous: Version, next: Version, required: Bump) => {
	const bump = bumps.find(
		(candidate) => compareStable(bumpVersion(previous, candidate), next) === 0,
	);
	if (bump === undefined) {
		return `${formatVersion(next)} does not follow ${formatVersion(previous)}; release ${bumps
			.map((candidate) => formatVersion(bumpVersion(previous, candidate)))
			.join(", ")} instead.`;
	}
	return bumps.indexOf(bump) < bumps.indexOf(required)
		? `The release notes need a ${required} release, but ${formatVersion(next)} is a ${bump} release.`
		: undefined;
};

export const releaseChannel = (version: Version, tags: ReadonlyArray<string>): ReleaseChannel => {
	if (version.prerelease !== undefined) {
		return { latest: false, npmTag: "next", majorLatest: false };
	}
	const newer = tags
		.map(parseVersion)
		.filter(
			(tagged): tagged is Version =>
				tagged !== undefined &&
				tagged.prerelease === undefined &&
				compareStable(tagged, version) > 0,
		);
	const latest = newer.length === 0;
	return {
		latest,
		majorLatest: !newer.some(({ major }) => major === version.major),
		npmTag: latest ? "latest" : `release-${version.major}.${version.minor}`,
	};
};
