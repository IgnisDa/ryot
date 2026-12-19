import assert from "node:assert/strict";

import {
	publishedWorkspaces,
	root,
	workspaceDependencies,
	workspaces,
} from "@ryot-io/repository/workspaces";

const authorPackages = [
	"@ryot-io/cli",
	"@ryot-io/plugin-kit",
	"@ryot-io/plugin-ui-sdk",
	"@ryot-io/plugin-client-sdk",
	"@ryot-io/plugin-backend-sdk",
	"@ryot-io/media-plugin",
	"@ryot-io/fitness-plugin",
];
const excludedSources = [
	"!**/*.test.ts",
	"!**/*.test.tsx",
	"!**/*.test-support.ts",
	"!**/*.test-support.tsx",
	"!**/fixtures/**",
	"!**/test-fixtures/**",
];

const publishedNames = new Set(publishedWorkspaces.map(({ manifest }) => manifest.name));
const licenseFiles = publishedWorkspaces.map(({ directory }) =>
	Bun.file(`${root}${directory}/LICENSE`),
);
const licenseExists = await Promise.all(licenseFiles.map((file) => file.exists()));
const readmeExists = await Promise.all(
	publishedWorkspaces.map(({ directory }) => Bun.file(`${root}${directory}/README.md`).exists()),
);
const licenses = await Promise.all(
	licenseFiles.map((file, index) =>
		licenseExists[index] === true ? file.text() : Promise.resolve(undefined),
	),
);
const rootLicense = await Bun.file(`${root}LICENSE`).text();
const problems: Array<string> = [];
const expect = (condition: boolean, directory: string, problem: string) => {
	if (!condition) {
		problems.push(`${directory}: ${problem}`);
	}
};

for (const name of authorPackages) {
	expect(publishedNames.has(name), name, "plugin authors install it, so it needs a publishConfig");
}

for (const { manifest, directory } of workspaces) {
	expect(manifest.private === true, directory, "must be private; only pack.ts publishes packages");
}

publishedWorkspaces.forEach(({ manifest, directory }, index) => {
	const plugin = directory.startsWith("plugins/");
	const license = licenses[index];
	const files = manifest.files ?? [];
	expect(manifest.version === "0.0.0", directory, 'version must be "0.0.0"; releases set it');
	expect(
		manifest.license === (plugin ? "Elastic-2.0" : "MIT"),
		directory,
		`license must be ${plugin ? "Elastic-2.0, like the rest of Ryot's plugins" : "MIT"}`,
	);
	expect(readmeExists[index] === true, directory, "needs a README.md for its npm page");
	expect(
		plugin ? license === rootLicense : license?.startsWith("MIT License\n") === true,
		directory,
		plugin ? "LICENSE must copy the root LICENSE" : "LICENSE must be the MIT License",
	);
	expect(
		manifest.repository?.url === "git+https://github.com/IgnisDa/ryot.git" &&
			manifest.repository.directory === directory,
		directory,
		"repository must name the Ryot repository and this directory",
	);
	expect(
		manifest.publishConfig?.access === "public",
		directory,
		'publishConfig.access must be "public"',
	);
	expect(
		files.length > excludedSources.length &&
			excludedSources.every(
				(pattern, offset) => files.at(offset - excludedSources.length) === pattern,
			),
		directory,
		`files must list the published source roots, then ${excludedSources.join(", ")}`,
	);
	for (const name of workspaceDependencies(manifest)) {
		expect(publishedNames.has(name), directory, `depends on ${name}, which is not published`);
	}
});

expect(
	new Set(licenses.filter((_, index) => publishedWorkspaces[index]?.manifest.license === "MIT"))
		.size === 1,
	"packages",
	"every MIT package must carry the same LICENSE file",
);

assert.deepEqual(
	problems,
	[],
	"Published packages are misconfigured; see tooling/publishing/README.md.",
);
