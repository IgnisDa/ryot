import { fillerPhrase } from "@ryot-io/i18n/compiler/phrases";
import { AST_NODE_TYPES, TSESLint, type TSESTree } from "@typescript-eslint/utils";

type Node = TSESTree.Node;
type Context = Parameters<Rule["create"]>[0];
type Scope = ReturnType<Context["sourceCode"]["getScope"]>;
type Rule = TSESLint.RuleModule<"invalid", [ManifestOptions?]>;
type ManifestOptions = { allow: { file: string; owners: "*" | string[] }[] };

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
	if (node.type !== AST_NODE_TYPES.MemberExpression) {
		return undefined;
	}
	if (!node.computed) {
		return node.property.name;
	}
	return node.property.type === AST_NODE_TYPES.Literal && typeof node.property.value === "string"
		? node.property.value
		: undefined;
};

const getImportedName = (specifier: Node) => {
	if (specifier.type !== AST_NODE_TYPES.ImportSpecifier) {
		return undefined;
	}
	return specifier.imported.type === AST_NODE_TYPES.Identifier
		? specifier.imported.name
		: specifier.imported.value;
};

const variableFor = (context: Context, node: Node) => {
	if (node.type !== AST_NODE_TYPES.Identifier) {
		return undefined;
	}
	let scope: null | Scope = context.sourceCode.getScope(node);
	while (scope) {
		const variable = scope.set.get(node.name);
		if (variable?.defs.length) {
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
		definition?.type === TSESLint.Scope.DefinitionType.ImportBinding &&
		definition.parent.type === AST_NODE_TYPES.ImportDeclaration &&
		definition.parent.source.value === source &&
		(name === "*"
			? definition.node.type === AST_NODE_TYPES.ImportNamespaceSpecifier
			: getImportedName(definition.node) === name)
	);
};

const isEffectBinding = (context: Context, node: Node) => {
	if (node.type === AST_NODE_TYPES.Identifier) {
		return (
			importedFrom(context, node, "effect/Effect", "*") ||
			[...effectFacadeSources].some((source) => importedFrom(context, node, source, "Effect"))
		);
	}
	return (
		node.type === AST_NODE_TYPES.MemberExpression &&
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
	return definition?.type === TSESLint.Scope.DefinitionType.Variable
		? definition.node.init
		: undefined;
};

const isAsync = (node: Node | null | undefined) => !!node && "async" in node && node.async;
const isPromise = (
	context: Context,
	node: Node,
	seen = new Set<Scope["variables"][number]>(),
): boolean => {
	if (node.type === AST_NODE_TYPES.Identifier) {
		const variable = variableFor(context, node);
		if (!variable || seen.has(variable)) {
			return false;
		}
		seen.add(variable);
		const initializer = initializerOf(context, node);
		return initializer ? isPromise(context, initializer, seen) : false;
	}
	if (node.type === AST_NODE_TYPES.NewExpression) {
		return (
			node.callee.type === AST_NODE_TYPES.Identifier &&
			node.callee.name === "Promise" &&
			!variableFor(context, node.callee)
		);
	}
	if (node.type !== AST_NODE_TYPES.CallExpression) {
		return false;
	}
	if (node.callee.type === AST_NODE_TYPES.Identifier) {
		const variable = variableFor(context, node.callee);
		const definition = variable?.defs[0];
		return (
			(node.callee.name === "fetch" && !variable) ||
			(definition?.type === TSESLint.Scope.DefinitionType.FunctionName &&
				isAsync(definition.node)) ||
			isAsync(initializerOf(context, node.callee))
		);
	}
	const callee = node.callee;
	return (
		callee.type === AST_NODE_TYPES.MemberExpression &&
		((promiseFactories.has(propertyName(callee) ?? "") &&
			callee.object.type === AST_NODE_TYPES.Identifier &&
			callee.object.name === "Promise" &&
			!variableFor(context, callee.object)) ||
			(promiseMethods.has(propertyName(callee) ?? "") && isPromise(context, callee.object, seen)))
	);
};

const isWorkflowFactory = (context: Context, node: Node) =>
	importedFrom(context, node, "effect/workflow", "Workflow") ||
	(node.type === AST_NODE_TYPES.MemberExpression &&
		propertyName(node) === "Workflow" &&
		importedFrom(context, node.object, "effect/workflow", "*"));

const isWorkflow = (
	context: Context,
	node: Node,
	seen = new Set<Scope["variables"][number]>(),
): boolean => {
	if (node.type === AST_NODE_TYPES.Identifier) {
		const variable = variableFor(context, node);
		if (!variable || seen.has(variable)) {
			return false;
		}
		seen.add(variable);
		const initializer = initializerOf(context, node);
		return initializer ? isWorkflow(context, initializer, seen) : false;
	}
	return (
		node.type === AST_NODE_TYPES.CallExpression &&
		node.callee.type === AST_NODE_TYPES.MemberExpression &&
		propertyName(node.callee) === "make" &&
		isWorkflowFactory(context, node.callee.object)
	);
};

const manifestTable = "pluginRevisionManifest";
const manifestTableName = /\bplugin_revision_manifest\b/;
const revisionNames = new Set([manifestTable, "pluginRevision"]);
const typePositionTypes = new Set(["TSTypeQuery", "TSTypeReference", "TSIndexedAccessType"]);
const functionTypes = new Set(["FunctionExpression", "ArrowFunctionExpression"]);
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
		(node.type === AST_NODE_TYPES.CallExpression &&
			node.arguments.some((argument) => functionTypes.has(argument.type))));

const nameOf = (node: Node) => {
	if (node.type === AST_NODE_TYPES.Identifier) {
		return node.name;
	}
	return node.type === AST_NODE_TYPES.Literal && typeof node.value === "string"
		? node.value
		: undefined;
};

const isInsideCallArguments = (ancestors: Node[], index: number) =>
	ancestors.some(
		(ancestor, position) =>
			position > index &&
			ancestor.type === AST_NODE_TYPES.CallExpression &&
			ancestor.callee !== ancestors[position - 1],
	);

function parents(node: Node) {
	const result: Node[] = [];
	for (let current = node; current.type !== AST_NODE_TYPES.Program; current = current.parent) {
		result.push(current.parent);
	}
	return result;
}
const ownerOf = (ancestors: Node[]) => {
	for (const [index, ancestor] of ancestors.entries()) {
		if (
			ancestor.type === AST_NODE_TYPES.VariableDeclarator &&
			ancestor.id.type === AST_NODE_TYPES.Identifier
		) {
			const { init } = ancestor;
			if (
				init &&
				(functionTypes.has(init.type) ||
					init.type === AST_NODE_TYPES.CallExpression ||
					init.type === AST_NODE_TYPES.ObjectExpression)
			) {
				return ancestor.id.name;
			}
		} else if (ancestor.type === AST_NODE_TYPES.FunctionDeclaration && ancestor.id) {
			return ancestor.id.name;
		} else if (
			(ancestor.type === AST_NODE_TYPES.Property ||
				ancestor.type === AST_NODE_TYPES.MethodDefinition) &&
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
			(ancestor.type === AST_NODE_TYPES.ImportDeclaration && ancestor.importKind === "type") ||
			(ancestor.type === AST_NODE_TYPES.ImportSpecifier && ancestor.importKind === "type"),
	);

const endsInRevision = (node: Node) => {
	if (node.type === AST_NODE_TYPES.Identifier) {
		return revisionNames.has(node.name);
	}
	return (
		node.type === AST_NODE_TYPES.MemberExpression && revisionNames.has(propertyName(node) ?? "")
	);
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
	if (node.type === AST_NODE_TYPES.TemplateElement) {
		return node.value.cooked ?? node.value.raw;
	}
	return "value" in node && typeof node.value === "string" ? node.value : undefined;
};

const stringRule = (
	message: string,
	matches: (value: string, node: Node) => boolean,
	nodeTypes = ["Literal", "TemplateElement"],
): Rule => ({
	meta: { schema: [], type: "problem", messages: { invalid: message } },
	create(context) {
		const check = (node: Node) => {
			const value = stringValue(node);
			if (value !== undefined && matches(value, node)) {
				context.report({ node, messageId: "invalid" });
			}
		};
		return Object.fromEntries(nodeTypes.map((type) => [type, check]));
	},
});

const translatedProps = new Set([
	"alt",
	"hint",
	"title",
	"label",
	"aria-label",
	"placeholder",
	"description",
]);

const plugin: { meta: { name: string }; rules: Record<string, Rule> } = {
	meta: { name: "ryot" },
	rules: {
		"no-filler-phrases": stringRule(
			"Leave out filler and hype; say what happens.",
			(value) => fillerPhrase.test(value),
			["Literal", "TemplateElement", "JSXText"],
		),
		"no-uppercase-tracking": stringRule(
			"Do not uppercase or letter-space labels; section labels are sentence case text-label font-semibold text-text-muted.",
			(value) => uppercaseOrTracking.test(value),
		),
		"no-off-scale-text-size": stringRule(
			"Use a theme type scale size (text-micro, text-label, text-body, text-heading, text-metric, text-title, text-display, text-timer), not an arbitrary or default Tailwind text size. Touch text inputs use text-base with a pointer-fine: scale size.",
			offScaleTextSize,
		),
		"no-dot-separator": stringRule(
			'Compose separated text in an ICU message or with a list formatter, not by joining with " \u00b7 " in code.',
			(value, node) =>
				value.includes(dotSeparator) ||
				(node.type !== AST_NODE_TYPES.JSXText && value.trim() === "\u00b7"),
			["Literal", "TemplateElement", "JSXText"],
		),
		"no-workflow-to-layer": {
			meta: {
				schema: [],
				type: "problem",
				messages: {
					invalid:
						"Register workflows with implementWorkflow from kernel/backend/src/platform/workflow/scope.ts.",
				},
			},
			create(context) {
				return {
					CallExpression(node) {
						const { callee } = node;
						if (
							callee.type === AST_NODE_TYPES.MemberExpression &&
							propertyName(callee) === "toLayer" &&
							isWorkflow(context, callee.object)
						) {
							context.report({ messageId: "invalid", node: callee.property });
						}
					},
				};
			},
		},
		"no-promise-chains": {
			meta: {
				schema: [],
				type: "problem",
				messages: {
					invalid:
						"Use Effect for application-owned async work, or async/await at a Promise-native boundary; do not chain .then/.catch/.finally.",
				},
			},
			create(context) {
				return {
					CallExpression(node) {
						const { callee } = node;
						if (
							callee.type !== AST_NODE_TYPES.MemberExpression ||
							!promiseMethods.has(propertyName(callee) ?? "") ||
							isEffectBinding(context, callee.object) ||
							!isPromise(context, callee.object)
						) {
							return;
						}
						context.report({ messageId: "invalid", node: callee.property });
					},
				};
			},
		},
		"no-untranslated-props": {
			meta: {
				schema: [],
				type: "problem",
				messages: { invalid: "Translate user-facing JSX attributes." },
			},
			create(context) {
				return {
					JSXAttribute(node) {
						if (
							node.name.type !== AST_NODE_TYPES.JSXIdentifier ||
							!translatedProps.has(node.name.name)
						) {
							return;
						}
						const value =
							node.value?.type === AST_NODE_TYPES.JSXExpressionContainer
								? node.value.expression
								: node.value;
						if (
							(value?.type === AST_NODE_TYPES.Literal &&
								typeof value.value === "string" &&
								value.value.trim()) ||
							(value?.type === AST_NODE_TYPES.TemplateLiteral &&
								value.quasis.some((part) => part.value.raw.trim()))
						) {
							context.report({ node, messageId: "invalid" });
						}
					},
				};
			},
		},
		"no-test-doubles": {
			meta: {
				schema: [],
				type: "problem",
				messages: { invalid: "Inject Effect Layers, TestClock, or plain recording functions." },
			},
			create(context) {
				const report = (node: Node) => context.report({ node, messageId: "invalid" });
				const checkSpecifiers = (
					node: Extract<Node, { type: "ImportDeclaration" | "ExportNamedDeclaration" }>,
				) => {
					if (!testSources.has(node.source?.value ?? "")) {
						return;
					}
					for (const specifier of node.specifiers) {
						const name =
							specifier.type === AST_NODE_TYPES.ExportSpecifier
								? nameOf(specifier.local)
								: getImportedName(specifier);
						if (
							specifier.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
							testDoubles.has(name ?? "")
						) {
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
				type: "problem",
				messages: { invalid: "{{message}} (owner: {{owner}})" },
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
											anyOf: [
												{ enum: ["*"], type: "string" },
												{ type: "array", items: { type: "string" } },
											],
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
					.match(/(?:^|\/)(kernel\/backend\/src\/.*)$/)?.[1];
				if (!file || unguardedPatterns.some((pattern) => pattern.test(file))) {
					return {};
				}
				const allowed = context.options[0]?.allow.find((item) => item.file === file)?.owners;
				const check = (node: Node, message: string) => {
					const owner = ownerOf(parents(node));
					if (allowed === "*" || (owner !== undefined && allowed?.includes(owner))) {
						return;
					}
					context.report({ node, messageId: "invalid", data: { owner, message } });
				};
				const checkText = (node: Node, text: string) => {
					if (manifestTableName.test(text)) {
						check(
							node,
							`Do not read plugin_revision_manifest outside the allowlisted cold owners; use revision section columns or definition_* rows.`,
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
							callee.type === AST_NODE_TYPES.MemberExpression &&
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
							(parent?.type === AST_NODE_TYPES.VariableDeclarator && parent.id === node) ||
							(parent?.type === AST_NODE_TYPES.ImportSpecifier &&
								parent.local === node &&
								parent.imported !== node &&
								parent.imported.type === AST_NODE_TYPES.Identifier &&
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
