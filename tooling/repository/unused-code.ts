import assert from "node:assert/strict";

import { sortBy } from "@ryot-io/ts-utils/lodash";
import { parseSync } from "oxc-parser";

/** Names only tests use that production code must keep, each with the reason it stays there. */
const allowed: ReadonlyArray<{
	readonly file: string;
	readonly reason: string;
	readonly names: ReadonlyArray<string>;
}> = [
	{
		names: ["oauthStorageLayer"],
		file: "kernel/client/src/modules/auth/oauth-storage.ts",
		reason: "Tests supply the platform adapter that production reads from the browser or device.",
	},
	{
		names: ["clientStorageLayer"],
		file: "kernel/client/src/persistence/storage.ts",
		reason: "Tests supply the platform adapter that production reads from the browser or device.",
	},
	{
		names: ["oauthTokenServiceLayer"],
		file: "kernel/client/src/modules/auth/token-service.ts",
		reason: "Tests supply the platform adapter that production reads from the browser or device.",
	},
	{
		names: ["makePluginCatalogEventsLayer"],
		file: "kernel/client/src/modules/plugins/catalog/events.ts",
		reason: "Tests supply the platform adapter that production reads from the browser or device.",
	},
	{
		names: ["activeSignalSchemasRecipe"],
		file: "packages/ryotql-recipes/src/signal-schemas.ts",
		reason: "Per-channel notification choices replace the rules these read.",
	},
	{
		names: ["notificationSubscriptionsRecipe"],
		file: "packages/ryotql-recipes/src/notification-subscriptions.ts",
		reason: "Per-channel notification choices replace the rules these read.",
	},
	{
		file: "kernel/backend/src/modules/automations/repository.ts",
		names: ["AutomationsRepository.listActiveNotificationSubscriptions"],
		reason: "Per-channel notification choices replace the rules these read.",
	},
	{
		reason: "Test support installs plugins through these.",
		file: "kernel/backend/src/modules/plugins/packages/ingestion-service.ts",
		names: ["PluginIngestionService.listPlugins", "PluginIngestionService.ingestSystemPlugin"],
	},
];

const root = new URL("../..", import.meta.url).pathname;
// Plugin authors use the exports of these packages.
const publicApi =
	/^packages\/(plugin-(backend|client|ui)-sdk|plugin-kit|cli|ryotql|i18n|ts-utils)\//;
const excluded =
	/(^e2e\/|\/unused-code\.ts$|\.generated\.|\.(test|spec|measure|type-test)(-\w+)?\.tsx?$|-types\.ts$|\/(test-support|test-utils|testing)\.ts$|\/(drizzle|fixtures|test|tests|testing|test-fixtures|plugin-templates)\/)/;
// Raw SQL names tables, frameworks load route and configuration modules by path, and commands run
// tooling modules.
const notDeclaring =
	/(^tooling\/|\/schema\/tables\/|\/routes\/|^apps\/website\/app\/root\.tsx$|\.config\.ts$)/;

const listed = Bun.spawnSync(
	["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.ts", "*.tsx"],
	{ cwd: root },
);
assert.ok(listed.success, listed.stderr.toString());
const candidates = listed.stdout
	.toString()
	.split("\0")
	.filter((file) => file !== "" && !excluded.test(file));

type Node = Readonly<Record<string, unknown>> & {
	readonly end: number;
	readonly type: string;
	readonly start: number;
};
type Declaration = {
	readonly file: string;
	readonly line: number;
	readonly name: string;
	readonly label: string;
	readonly nodes: ReadonlyArray<Node>;
};

const isArray = (value: unknown): value is readonly unknown[] => Array.isArray(value);
const isNode = (value: unknown): value is Node =>
	typeof value === "object" &&
	value !== null &&
	"type" in value &&
	typeof value.type === "string" &&
	"start" in value;
const nodesOf = (value: unknown): ReadonlyArray<Node> =>
	(isArray(value) ? value : [value]).filter(isNode);

function* descendants(start: unknown): Generator<Node> {
	const pending: unknown[] = [start];
	while (pending.length > 0) {
		const value = pending.pop();
		if (isArray(value)) {
			pending.push(...value);
		} else if (isNode(value)) {
			yield value;
			pending.push(...Object.values(value));
		}
	}
}

const nameOf = (value: unknown) => {
	const [node] = nodesOf(value);
	return node?.type === "Identifier" && typeof node["name"] === "string" ? node["name"] : null;
};

const variablesOf = (statement: Node) =>
	statement.type === "VariableDeclaration" ? nodesOf(statement["declarations"]) : [];

const exportedNames = (statement: Node) => {
	const [declaration] = nodesOf(statement["declaration"]);
	if (statement.type !== "ExportNamedDeclaration" || declaration === undefined) {
		return [];
	}
	const variables = variablesOf(declaration);
	return (variables.length > 0 ? variables : [declaration]).flatMap(({ id }) => nameOf(id) ?? []);
};

/** The members of the object a `Context.Service` class returns from `make`, with their bodies. */
const serviceMembers = function* (source: string, program: Node) {
	for (const node of descendants(program)) {
		const [parent] = nodesOf(node["superClass"]);
		if (
			node.type !== "ClassDeclaration" ||
			parent === undefined ||
			!/^Context\.Service\s*</.test(source.slice(parent.start, parent.end))
		) {
			continue;
		}
		for (const property of descendants(parent["arguments"])) {
			if (property.type !== "Property" || nameOf(property["key"]) !== "make") {
				continue;
			}
			const [make] = sortBy(
				[...descendants(property["value"])].filter(
					({ type }) => type === "FunctionExpression" || type === "ArrowFunctionExpression",
				),
				({ start }) => start,
			);
			const statements = nodesOf(nodesOf(make?.["body"])[0]?.["body"]);
			const [returned] = nodesOf(
				statements.find(({ type }) => type === "ReturnStatement")?.["argument"],
			);
			for (const member of nodesOf(returned?.["properties"])) {
				const name = nameOf(member["key"]);
				if (name !== null) {
					yield {
						name,
						label: `${nameOf(node["id"])}.${name}`,
						nodes: [
							member,
							...statements.filter((statement) =>
								variablesOf(statement).some(
									({ id }) => nameOf(id) === (nameOf(member["value"]) ?? name),
								),
							),
						],
					};
				}
			}
		}
	}
};

const declarations: Declaration[] = [];
const uses = new Map<string, { readonly file: string; readonly start: number }[]>();
const present = await Promise.all(candidates.map((file) => Bun.file(root + file).exists()));
const files = candidates.filter((_, index) => present[index]);
const sources = await Promise.all(files.map((file) => Bun.file(root + file).text()));
for (const [index, file] of files.entries()) {
	const source = sources[index] ?? "";
	const { program } = parseSync(file, source);
	const [module] = nodesOf(program);
	assert.ok(module);
	for (const statement of nodesOf(module["body"])) {
		if (statement.type === "ImportDeclaration") {
			continue;
		}
		for (const node of descendants(statement)) {
			const name = node["type"] === "Literal" ? node["value"] : node["name"];
			if (typeof name === "string" && /^[\w$]+$/.test(name)) {
				uses.set(name, [...(uses.get(name) ?? []), { file, start: node.start }]);
			}
		}
	}
	if (notDeclaring.test(file) || publicApi.test(file)) {
		continue;
	}
	const found = [
		...nodesOf(module["body"]).flatMap((statement) =>
			exportedNames(statement).map((name) => ({ name, label: name, nodes: [statement] })),
		),
		...serviceMembers(source, module),
	];
	for (const item of found) {
		const line = source.slice(0, item.nodes[0]?.start).split("\n").length;
		declarations.push({ ...item, file, line });
	}
}

const unused = declarations.filter(
	({ file, name, nodes }) =>
		!(uses.get(name) ?? []).some(
			(use) =>
				use.file !== file || !nodes.some(({ end, start }) => use.start >= start && use.start < end),
		),
);
const isAllowed = ({ file, label }: Declaration) =>
	allowed.some((entry) => entry.file === file && entry.names.includes(label));
const stale = allowed.flatMap(({ file, names }) =>
	names
		.filter((name) => !unused.some((item) => item.file === file && item.label === name))
		.map((name) => `${file}  ${name}`),
);
assert.deepEqual(stale, [], "Remove these entries from tooling/repository/unused-code.ts.");
const violations = unused.filter((item) => !isAllowed(item));
assert.equal(
	violations.length,
	0,
	[
		"Production code never uses these exports and service methods. Remove them with the tests that only cover them, or add a reasoned entry to tooling/repository/unused-code.ts.",
		...violations.map(({ file, line, label }) => `${file}:${line}  ${label}`),
	].join("\n"),
);
