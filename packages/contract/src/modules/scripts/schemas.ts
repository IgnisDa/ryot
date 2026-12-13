import { Schema } from "effect";

import { SandboxFailureKind } from "../../errors";
import { AccessClass } from "../../oauth";
import {
	ImportRunId,
	IntegrationId,
	PluginConfigRevisionId,
	PluginId,
	PluginRevisionId,
	SandboxScriptId,
	UserId,
} from "../../schema/brands";
import { strictStruct } from "../../schema/utils";
import {
	AutomationAfterInputProjection,
	AutomationInvocationFields,
	AutomationPolicyInputProjection,
} from "../automations/lifecycle";
import { SandboxExecutionMetadata } from "../plugins/execution-metadata";
import { AuthoredPropertySchema } from "../plugins/manifest-text";
import {
	PluginProviderOperation,
	ProviderEntityInputs,
	ProviderRelatedInputs,
} from "../plugins/provider-inputs";
import { SandboxBoundaryReason } from "./boundary-reason";
import { POLICY_SAFE_SANDBOX_CAPABILITIES } from "./wire";

export const ProviderInformation = Schema.Struct({
	source: Schema.String,
	canonicalLanguage: Schema.optional(Schema.String),
});

export type ProviderInformation = Schema.Schema.Type<typeof ProviderInformation>;

export const SandboxScriptKind = Schema.Literals([
	"operation",
	"workflow",
	"provider",
	"automation",
	"fold",
	"query",
	"assistant-program",
]);

export const SandboxScriptMetadata = Schema.Struct({
	name: Schema.optional(Schema.String),
	slug: Schema.optional(Schema.String),
	kind: Schema.optional(SandboxScriptKind),
	assetInputs: Schema.optional(ProviderEntityInputs),
	relatedInputs: Schema.optional(ProviderRelatedInputs),
	translationInputs: Schema.optional(ProviderEntityInputs),
	capabilities: Schema.optional(Schema.Array(Schema.String)),
	runtimeImports: SandboxExecutionMetadata.fields.runtimeImports,
	requiredPluginConfigKeys: Schema.optional(Schema.Array(Schema.String)),
	providerOperations: Schema.optional(Schema.Array(PluginProviderOperation)),
	automationType: Schema.optional(Schema.Literals(["automation", "policy"])),
	searchOptionsSchema: Schema.optional(Schema.toType(AuthoredPropertySchema)),
	oauthConnectionFields: Schema.optional(SandboxExecutionMetadata.fields.oauthConnectionFields),
	executableDependencies: Schema.optional(SandboxExecutionMetadata.fields.executableDependencies),
	optionalPluginConfigKeys: Schema.optional(
		SandboxExecutionMetadata.fields.optionalPluginConfigKeys,
	),
	inputProjection: Schema.optional(
		Schema.Union([AutomationAfterInputProjection, AutomationPolicyInputProjection]),
	),
});

export type SandboxScriptMetadata = Schema.Schema.Type<typeof SandboxScriptMetadata>;

const SandboxScriptManifestFields = {
	...SandboxExecutionMetadata.fields,
	name: Schema.String,
	slug: Schema.String,
};

export const SandboxScriptManifest = Schema.Union([
	Schema.Struct({ ...SandboxScriptManifestFields, kind: Schema.Literal("operation") }),
	Schema.Struct({ ...SandboxScriptManifestFields, kind: Schema.Literal("fold") }),
	Schema.Struct({
		...SandboxScriptManifestFields,
		kind: Schema.Literal("query"),
		capabilities: Schema.Array(Schema.Literals([...POLICY_SAFE_SANDBOX_CAPABILITIES])),
	}),
	Schema.Struct({ ...SandboxScriptManifestFields, kind: Schema.Literal("assistant-program") }),
	Schema.Struct({
		...SandboxScriptManifestFields,
		kind: Schema.Literal("automation"),
		automationType: Schema.Literal("automation"),
		inputProjection: AutomationAfterInputProjection,
	}),
	Schema.Struct({
		...SandboxScriptManifestFields,
		kind: Schema.Literal("automation"),
		automationType: Schema.Literal("policy"),
		inputProjection: AutomationPolicyInputProjection,
		capabilities: Schema.Array(Schema.Literals([...POLICY_SAFE_SANDBOX_CAPABILITIES])),
	}),
	Schema.Struct({
		...SandboxScriptManifestFields,
		capabilities: Schema.Tuple([]),
		kind: Schema.Literal("workflow"),
	}),
	Schema.Struct({
		...SandboxScriptManifestFields,
		kind: Schema.Literal("provider"),
		assetInputs: Schema.optional(ProviderEntityInputs),
		relatedInputs: Schema.optional(ProviderRelatedInputs),
		translationInputs: Schema.optional(ProviderEntityInputs),
		providerOperations: Schema.Array(PluginProviderOperation),
		searchOptionsSchema: Schema.optional(Schema.toType(AuthoredPropertySchema)),
	}),
]);

export type SandboxScriptManifest = Schema.Schema.Type<typeof SandboxScriptManifest>;

export const SandboxCompilationDiagnostic = Schema.Struct({
	code: Schema.String,
	file: Schema.String,
	line: Schema.Finite,
	column: Schema.Finite,
	message: Schema.String,
	length: Schema.optional(Schema.Finite),
	severity: Schema.Literals(["error", "warning", "info"]),
});

export type SandboxCompilationDiagnostic = Schema.Schema.Type<typeof SandboxCompilationDiagnostic>;

export class SandboxCompilationFailure extends Schema.TaggedError<
	SandboxCompilationFailure,
	{ readonly brand: unique symbol }
>()("SandboxCompilationFailure", {
	message: Schema.String,
	diagnostics: Schema.Array(SandboxCompilationDiagnostic),
}) {}

export const EnqueueSandboxBody = strictStruct({
	scriptId: SandboxScriptId,
	context: Schema.optional(Schema.Unknown),
});

export type EnqueueSandboxBody = Schema.Schema.Type<typeof EnqueueSandboxBody>;

const automationRunSubjectFields = {
	accountUserId: Schema.NullOr(UserId),
	type: Schema.Literal("automation-run"),
	causation: AutomationInvocationFields.causation,
	executionUserId: AutomationInvocationFields.executionUserId,
};
const afterRunSubjectFields = {
	...automationRunSubjectFields,
	stage: Schema.Literal("after"),
	runId: AutomationInvocationFields.runId,
	triggerId: AutomationInvocationFields.triggerId,
};

export const SandboxExecutionSubject = Schema.Union([
	strictStruct({ type: Schema.Literal("system") }),
	strictStruct({ userId: UserId, accessClass: AccessClass, type: Schema.Literal("agent") }),
	strictStruct({ userId: UserId, type: Schema.Literal("projection") }),
	// A build declaring a plugin's manifest, on behalf of the plugin's owner.
	strictStruct({ userId: UserId, type: Schema.Literal("plugin-build") }),
	strictStruct({
		userId: UserId,
		plugins: Schema.Array(PluginId),
		language: Schema.NullOr(Schema.String),
		type: Schema.Literal("publication-visitor"),
	}),
	// Only trusted kernel dispatch sets integration and import run IDs, so scripts cannot widen
	// credential or snapshot scope by supplying an ID.
	strictStruct({
		userId: UserId,
		type: Schema.Literal("user"),
		importRunId: Schema.optional(ImportRunId),
		accessClass: Schema.optional(AccessClass),
		integrationId: Schema.optional(IntegrationId),
		// A dry run of the owner's built plugin draft: changes are validated, never written.
		dryRun: Schema.optional(Schema.Literal(true)),
		integrationRunId: Schema.optional(ImportRunId),
	}),
	strictStruct({
		...afterRunSubjectFields,
		pluginId: PluginId,
		pluginRevisionId: PluginRevisionId,
		pluginConfigRevisionId: PluginConfigRevisionId,
	}),
	strictStruct({
		...afterRunSubjectFields,
		pluginId: Schema.Null,
		pluginRevisionId: Schema.Null,
		pluginConfigRevisionId: Schema.Null,
	}),
	// A policy decides a request in memory, so its run has no stored trigger or run.
	strictStruct({
		...automationRunSubjectFields,
		pluginId: PluginId,
		stage: Schema.Literal("before"),
		pluginRevisionId: PluginRevisionId,
		pluginConfigRevisionId: PluginConfigRevisionId,
	}),
]).pipe(
	Schema.check(
		Schema.makeFilter(
			(subject) =>
				subject.type !== "automation-run" ||
				subject.accountUserId === subject.executionUserId ||
				"Sandbox account must match its execution user",
		),
	),
);

export type SandboxExecutionSubject = Schema.Schema.Type<typeof SandboxExecutionSubject>;

export const sandboxSubjectUserId = (subject: SandboxExecutionSubject) => {
	if (
		subject.type === "user" ||
		subject.type === "projection" ||
		subject.type === "agent" ||
		subject.type === "plugin-build" ||
		subject.type === "publication-visitor"
	) {
		return subject.userId;
	}
	return subject.type === "automation-run" ? subject.executionUserId : null;
};

export const SandboxExecutionGrants = strictStruct({
	artifactPath: Schema.optional(Schema.String),
	artifactOwnerExecutionId: Schema.optional(Schema.String),
	namedArtifactPaths: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

export type SandboxExecutionGrants = Schema.Schema.Type<typeof SandboxExecutionGrants>;

export const SandboxExecutionPayload = strictStruct({
	context: Schema.Unknown,
	scriptId: SandboxScriptId,
	executionId: Schema.String,
	subject: SandboxExecutionSubject,
	startedAt: Schema.optional(Schema.String),
	grants: Schema.optional(SandboxExecutionGrants),
	workflowExecutionId: Schema.optional(Schema.String),
});

export type SandboxExecutionPayload = Schema.Schema.Type<typeof SandboxExecutionPayload>;

const SandboxTiming = Schema.Struct({ totalMs: Schema.Finite, executionMs: Schema.Finite });

const SandboxPendingResult = Schema.Struct({ status: Schema.Literal("pending") });

const SandboxFailedResult = Schema.Struct({
	error: Schema.String,
	status: Schema.Literal("failed"),
});

export const SandboxExecutionError = Schema.Struct({
	message: Schema.String,
	kind: SandboxFailureKind,
	line: Schema.optional(Schema.Finite),
	stack: Schema.optional(Schema.String),
	column: Schema.optional(Schema.Finite),
	data: Schema.optional(SandboxBoundaryReason),
	phase: Schema.Literals(["load", "input", "execute", "output"]),
});

export type SandboxExecutionError = Schema.Schema.Type<typeof SandboxExecutionError>;

const SandboxCompletedResult = Schema.Struct({
	value: Schema.Unknown,
	logs: Schema.Array(Schema.String),
	status: Schema.Literal("completed"),
	timing: Schema.optional(SandboxTiming),
	error: Schema.NullOr(SandboxExecutionError),
});

type SandboxCompletedResult = Schema.Schema.Type<typeof SandboxCompletedResult>;

export const SandboxRunResult = Schema.Union([
	SandboxFailedResult,
	SandboxPendingResult,
	SandboxCompletedResult,
]);

export type SandboxRunResult = Schema.Schema.Type<typeof SandboxRunResult>;
