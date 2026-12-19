import type { RuleTester } from "oxlint/plugins-dev";

type Rule = Parameters<RuleTester["run"]>[1];
type Context = Parameters<NonNullable<Rule["create"]>>[0];
type Scope = ReturnType<Context["sourceCode"]["getScope"]>;
type Node = Parameters<Context["sourceCode"]["getScope"]>[0];

const promiseMethods = new Set(["then", "catch", "finally"]);
const promiseFactories = new Set([
	"all",
	"any",
	"race",
	"reject",
	"resolve",
	"allSettled",
	"withResolvers",
]);

const effectFacadeSources = new Set(["effect", "@ryot-io/plugin-kit/effect"]);

const testSources = new Set(["bun:test", "@voila.dev/effect-bun-test"]);
const testDoubles = new Set(["mock", "jest", "spyOn", "setSystemTime"]);

const propertyName = (node: Node) => {
	if (node.type !== "MemberExpression") {
		return undefined;
	}
	if (!node.computed) {
		return node.property.name;
	}
	return node.property.type === "Literal" && typeof node.property.value === "string"
		? node.property.value
		: undefined;
};

const getImportedName = (specifier: Node) => {
	if (specifier.type !== "ImportSpecifier") {
		return undefined;
	}
	return specifier.imported.type === "Identifier"
		? specifier.imported.name
		: specifier.imported.value;
};

const variableFor = (context: Context, node: Node) => {
	if (node.type !== "Identifier") {
		return undefined;
	}
	let scope: null | Scope = context.sourceCode.getScope(node);
	while (scope) {
		const variable = scope.set.get(node.name);
		if (variable) {
			return variable;
		}
		scope = scope.upper;
	}
	return undefined;
};

const importedFrom = (context: Context, node: Node, source: string, name: string) => {
	const variable = variableFor(context, node);
	const definition = variable?.defs[0];
	return (
		definition?.type === "ImportBinding" &&
		definition.parent?.type === "ImportDeclaration" &&
		definition.parent.source.value === source &&
		(name === "*"
			? definition.node.type === "ImportNamespaceSpecifier"
			: getImportedName(definition.node) === name)
	);
};

const isEffectBinding = (context: Context, node: Node) => {
	if (node.type === "Identifier") {
		return (
			importedFrom(context, node, "effect/Effect", "*") ||
			[...effectFacadeSources].some((source) => importedFrom(context, node, source, "Effect"))
		);
	}
	return (
		node.type === "MemberExpression" &&
		propertyName(node) === "Effect" &&
		[...effectFacadeSources].some((source) => importedFrom(context, node.object, source, "*"))
	);
};

const initializerOf = (context: Context, node: Node) => {
	const variable = variableFor(context, node);
	if (
		!variable ||
		variable.references.some((reference) => reference.isWrite() && !reference.init)
	) {
		return undefined;
	}
	const definition = variable.defs[0];
	return definition?.type === "Variable" && definition.node.type === "VariableDeclarator"
		? definition.node.init
		: undefined;
};

const isAsync = (node: Node | null | undefined) => !!node && "async" in node && node.async;
const isPromise = (
	context: Context,
	node: Node,
	seen = new Set<Scope["variables"][number]>(),
): boolean => {
	if (node.type === "Identifier") {
		const variable = variableFor(context, node);
		if (!variable || seen.has(variable)) {
			return false;
		}
		seen.add(variable);
		const initializer = initializerOf(context, node);
		return initializer ? isPromise(context, initializer, seen) : false;
	}
	if (node.type === "NewExpression") {
		return (
			node.callee.type === "Identifier" &&
			node.callee.name === "Promise" &&
			!variableFor(context, node.callee)
		);
	}
	if (node.type !== "CallExpression") {
		return false;
	}
	if (node.callee.type === "Identifier") {
		const variable = variableFor(context, node.callee);
		const definition = variable?.defs[0];
		return (
			(node.callee.name === "fetch" && !variable) ||
			(definition?.type === "FunctionName" && isAsync(definition.node)) ||
			isAsync(initializerOf(context, node.callee))
		);
	}
	const callee = node.callee;
	return (
		callee.type === "MemberExpression" &&
		((promiseFactories.has(propertyName(callee) ?? "") &&
			callee.object.type === "Identifier" &&
			callee.object.name === "Promise" &&
			!variableFor(context, callee.object)) ||
			(promiseMethods.has(propertyName(callee) ?? "") && isPromise(context, callee.object, seen)))
	);
};

const isWorkflowFactory = (context: Context, node: Node) =>
	importedFrom(context, node, "effect/workflow", "Workflow") ||
	(node.type === "MemberExpression" &&
		propertyName(node) === "Workflow" &&
		importedFrom(context, node.object, "effect/workflow", "*"));

const isWorkflow = (
	context: Context,
	node: Node,
	seen = new Set<Scope["variables"][number]>(),
): boolean => {
	if (node.type === "Identifier") {
		const variable = variableFor(context, node);
		if (!variable || seen.has(variable)) {
			return false;
		}
		seen.add(variable);
		const initializer = initializerOf(context, node);
		return initializer ? isWorkflow(context, initializer, seen) : false;
	}
	return (
		node.type === "CallExpression" &&
		node.callee.type === "MemberExpression" &&
		propertyName(node.callee) === "make" &&
		isWorkflowFactory(context, node.callee.object)
	);
};

const manifestTable = "pluginRevisionManifest";
const manifestTableName = "plugin_revision_manifest";
const revisionNames = new Set([manifestTable, "pluginRevision"]);
const typePositionTypes = new Set(["TSTypeQuery", "TSTypeReference", "TSIndexedAccessType"]);
const functionTypes = new Set(["FunctionExpression", "ArrowFunctionExpression"]);
const backendSourcePrefix = "kernel/backend/src/";
const unguardedPatterns = [
	/\.test\.ts$/,
	/\.test-support\.ts$/,
	/(^|\/)test-support\.ts$/,
	/^kernel\/backend\/src\/testing\//,
	/^kernel\/backend\/src\/drizzle\//,
];

const isFunctionValue = (node: Node | null) =>
	node !== null &&
	(functionTypes.has(node.type) ||
		(node.type === "CallExpression" &&
			node.arguments.some((argument) => functionTypes.has(argument.type))));

const nameOf = (node: Node) => {
	if (node.type === "Identifier") {
		return node.name;
	}
	return node.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
};

const isInsideCallArguments = (ancestors: Node[], index: number) =>
	ancestors.some(
		(ancestor, position) =>
			position > index &&
			ancestor.type === "CallExpression" &&
			ancestor.callee !== ancestors[position - 1],
	);

function parents(node: Node) {
	const result: Node[] = [];
	for (let current = node; current.type !== "Program"; current = current.parent) {
		result.push(current.parent);
	}
	return result;
}
const ownerOf = (ancestors: Node[]) => {
	for (const [index, ancestor] of ancestors.entries()) {
		if (ancestor.type === "VariableDeclarator" && ancestor.id.type === "Identifier") {
			const { init } = ancestor;
			if (
				init &&
				(functionTypes.has(init.type) ||
					init.type === "CallExpression" ||
					init.type === "ObjectExpression")
			) {
				return ancestor.id.name;
			}
		} else if (ancestor.type === "FunctionDeclaration" && ancestor.id) {
			return ancestor.id.name;
		} else if (
			(ancestor.type === "Property" || ancestor.type === "MethodDefinition") &&
			isFunctionValue(ancestor.value) &&
			!isInsideCallArguments(ancestors, index)
		) {
			return nameOf(ancestor.key);
		}
	}
	return "<module>";
};

const isTypePosition = (ancestors: Node[]) =>
	ancestors.some(
		(ancestor) =>
			typePositionTypes.has(ancestor.type) ||
			(ancestor.type === "ImportDeclaration" && ancestor.importKind === "type") ||
			(ancestor.type === "ImportSpecifier" && ancestor.importKind === "type"),
	);

const endsInRevision = (node: Node) => {
	if (node.type === "Identifier") {
		return revisionNames.has(node.name);
	}
	return node.type === "MemberExpression" && revisionNames.has(propertyName(node) ?? "");
};

const arbitraryTextSize = /(?:^|\s)(?:[\w-]+:)*!?text-\[\d*\.?\d+(?:px|rem|em)\]/;
const defaultTextSize = /^(?:\S*:)?!?text-(?:xs|sm|base|lg|[2-9]?xl)!?(?:\/\S+)?$/;
const pointerFineScaleSize =
	/(?:^|\s)pointer-fine:!?text-(?:micro|label|body|heading|metric|title|display|timer)(?=\s|$)/;
const touchInputTextSize = (token: string, value: string) =>
	token === "pointer-coarse:text-base" ||
	(token === "text-base" && pointerFineScaleSize.test(value));
const offScaleTextSize = (value: string) =>
	arbitraryTextSize.test(value) ||
	value
		.split(/\s+/)
		.some((token) => defaultTextSize.test(token) && !touchInputTextSize(token, value));
const uppercaseOrTracking =
	/(?:^|\s)(?:[\w-]+:)*!?(?:uppercase|tracking-(?:wide|wider|widest))!?(?=\s|$)/;
const dotSeparator = " \u00b7 ";

const stringValue = (node: Node) => {
	if (node.type === "TemplateElement") {
		return node.value.cooked ?? node.value.raw;
	}
	return "value" in node && typeof node.value === "string" ? node.value : undefined;
};

const stringRule = (
	message: string,
	matches: (value: string, node: Node) => boolean,
	nodeTypes = ["Literal", "TemplateElement"],
): Rule => ({
	create(context) {
		const check = (node: Node) => {
			const value = stringValue(node);
			if (value !== undefined && matches(value, node)) {
				context.report({ node, message });
			}
		};
		return Object.fromEntries(nodeTypes.map((type) => [type, check]));
	},
});

const plugin: { meta: { name: string }; rules: Record<string, Rule> } = {
	meta: { name: "ryot" },
	rules: {
		"no-uppercase-tracking": stringRule(
			"Do not uppercase or letter-space labels; section labels are sentence case text-label font-semibold text-text-muted.",
			(value) => uppercaseOrTracking.test(value),
		),
		"no-dot-separator": stringRule(
			'Compose separated text in an ICU message or with a list formatter, not by joining with " \u00b7 " in code.',
			(value, node) =>
				value.includes(dotSeparator) || (node.type !== "JSXText" && value.trim() === "\u00b7"),
			["Literal", "TemplateElement", "JSXText"],
		),
		"no-off-scale-text-size": stringRule(
			"Use a theme type scale size (text-micro, text-label, text-body, text-heading, text-metric, text-title, text-display, text-timer), not an arbitrary or default Tailwind text size. Touch text inputs use text-base with a pointer-fine: scale size.",
			offScaleTextSize,
		),
		"no-workflow-to-layer": {
			create(context) {
				return {
					CallExpression(node) {
						const { callee } = node;
						if (
							callee.type === "MemberExpression" &&
							propertyName(callee) === "toLayer" &&
							isWorkflow(context, callee.object)
						) {
							context.report({
								node: callee.property,
								message:
									"Register workflows with implementWorkflow from kernel/backend/src/platform/workflow/scope.ts.",
							});
						}
					},
				};
			},
		},
		"no-promise-chains": {
			create(context) {
				return {
					CallExpression(node) {
						const { callee } = node;
						if (
							callee.type !== "MemberExpression" ||
							!promiseMethods.has(propertyName(callee) ?? "") ||
							isEffectBinding(context, callee.object) ||
							!isPromise(context, callee.object)
						) {
							return;
						}
						context.report({
							node: callee.property,
							message:
								"Use Effect for application-owned async work, or async/await at a Promise-native boundary; do not chain .then/.catch/.finally.",
						});
					},
				};
			},
		},
		"no-test-doubles": {
			create(context) {
				const report = (node: Node) =>
					context.report({
						node,
						message: "Inject Effect Layers, TestClock, or plain recording functions.",
					});
				const checkSpecifiers = (
					node: Extract<Node, { type: "ImportDeclaration" | "ExportNamedDeclaration" }>,
				) => {
					if (!testSources.has(node.source?.value ?? "")) {
						return;
					}
					for (const specifier of node.specifiers) {
						const name =
							specifier.type === "ExportSpecifier"
								? nameOf(specifier.local)
								: getImportedName(specifier);
						if (specifier.type === "ImportNamespaceSpecifier" || testDoubles.has(name ?? "")) {
							report(specifier);
						}
					}
				};
				return {
					ImportDeclaration: checkSpecifiers,
					ExportNamedDeclaration: checkSpecifiers,
					ExportAllDeclaration(node) {
						if (testSources.has(node.source.value)) {
							report(node.source);
						}
					},
				};
			},
		},
		"no-hot-manifest-read": {
			meta: {
				schema: [
					{
						type: "object",
						additionalProperties: false,
						properties: {
							allow: {
								type: "array",
								items: {
									type: "object",
									additionalProperties: false,
									required: ["file", "owners"],
									properties: {
										file: { type: "string" },
										owners: {
											anyOf: [{ const: "*" }, { type: "array", items: { type: "string" } }],
										},
									},
								},
							},
						},
					},
				],
			},
			create(context) {
				const file = context.filename
					.replaceAll("\\", "/")
					.replace(context.cwd.replaceAll("\\", "/") + "/", "");
				if (
					!file.startsWith(backendSourcePrefix) ||
					unguardedPatterns.some((pattern) => pattern.test(file))
				) {
					return {};
				}
				const options = context.options[0];
				const entries =
					options &&
					typeof options === "object" &&
					"allow" in options &&
					Array.isArray(options.allow)
						? options.allow
						: [];
				const entry = entries.find(
					(item) => item && typeof item === "object" && "file" in item && item.file === file,
				);
				const allowed =
					entry && typeof entry === "object" && "owners" in entry ? entry.owners : undefined;
				const check = (node: Node, message: string) => {
					const owner = ownerOf(parents(node));
					if (
						allowed === "*" ||
						(Array.isArray(allowed) && owner !== undefined && allowed.includes(owner))
					) {
						return;
					}
					context.report({ node, message: `${message} (owner: ${owner})` });
				};
				const checkText = (node: Node, text: string) => {
					if (text.includes(manifestTableName)) {
						check(
							node,
							`Do not read ${manifestTableName} outside the allowlisted cold owners; use revision section columns or definition_* rows.`,
						);
					}
				};
				return {
					TemplateElement(node) {
						checkText(node, node.value.cooked ?? node.value.raw);
					},
					Literal(node) {
						if (typeof node.value === "string") {
							checkText(node, node.value);
						}
					},
					CallExpression(node) {
						const { callee } = node;
						if (
							callee.type === "MemberExpression" &&
							propertyName(callee) === "update" &&
							node.arguments[0] &&
							endsInRevision(node.arguments[0])
						) {
							check(callee.property, "Do not update plugin revisions; they are immutable.");
						}
					},
					Identifier(node) {
						if (node.name !== manifestTable) {
							return;
						}
						const ancestors = parents(node);
						const [parent] = ancestors;
						if (
							isTypePosition(ancestors) ||
							(parent?.type === "VariableDeclarator" && parent.id === node) ||
							(parent?.type === "ImportSpecifier" &&
								parent.local === node &&
								parent.imported !== node &&
								parent.imported.type === "Identifier" &&
								parent.imported.name === node.name)
						) {
							return;
						}
						check(
							node,
							`Do not reference ${manifestTable} outside the allowlisted cold owners; use revision section columns or definition_* rows.`,
						);
					},
				};
			},
		},
	},
};
export default plugin;
