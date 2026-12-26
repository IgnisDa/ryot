import { SandboxRunError } from "@ryot-io/contract/errors";
import { AuthoredPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import {
	SandboxExecutionSubject,
	SandboxScriptMetadata,
	sandboxSubjectUserId,
} from "@ryot-io/contract/modules/scripts/schemas";
import {
	PluginConfigRevisionId,
	PluginId,
	PluginPackageId,
	PluginRevisionId,
	SandboxProviderId,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { KERNEL_NAMESPACE } from "@ryot-io/i18n/message";
import type { SandboxPrincipal } from "@ryot-io/sandbox/host/principal";
import { Effect, Schema } from "effect";

export const PluginSchemaScope = Schema.Struct({
	signalSchemaSlugs: Schema.Array(Schema.String),
	entitySchemaSlugs: Schema.Array(Schema.String),
	relationshipSchemaSlugs: Schema.Array(Schema.String),
	eventSchemas: Schema.Array(
		Schema.Struct({ eventSchemaSlug: Schema.String, entitySchemaSlug: Schema.String }),
	),
});

export type PluginSchemaScope = typeof PluginSchemaScope.Type;

// `scriptsDigest` hashes the revision's compiled script hashes, so a revision that lost scripts no
// longer matches its pins. The scripts and schema scope themselves are read by revision ID.
export const ScriptPluginRevision = Schema.Struct({
	id: PluginId,
	packageId: PluginPackageId,
	scriptsDigest: Schema.String,
	revisionId: PluginRevisionId,
	ownerId: Schema.NullOr(UserId),
	configSchema: AuthoredPropertySchema,
	configRevisionId: PluginConfigRevisionId,
	scope: Schema.Literals(["system", "user"]),
	userBootstrapScriptSlugs: Schema.Array(Schema.String),
	workflowScripts: Schema.Record(Schema.String, Schema.String),
});

export type ScriptPluginRevision = Schema.Schema.Type<typeof ScriptPluginRevision>;

type PluginRevisionPin = Pick<ScriptPluginRevision, "revisionId" | "configRevisionId">;

export const sameRevisionPin = (left: PluginRevisionPin, right: PluginRevisionPin) =>
	left.revisionId === right.revisionId && left.configRevisionId === right.configRevisionId;

/** Whether pins name the revision, or no revision for a kernel script. */
export const samePluginPin = (
	revision: null | PluginRevisionPin,
	pins: {
		readonly pluginRevisionId: null | string;
		readonly pluginConfigRevisionId: null | string;
	},
) =>
	(revision?.revisionId ?? null) === pins.pluginRevisionId &&
	(revision?.configRevisionId ?? null) === pins.pluginConfigRevisionId;

export const ScriptInstallationInitialization = Schema.Struct({
	activationId: Schema.String,
	installationId: Schema.String,
});
export type ScriptInstallationInitialization = typeof ScriptInstallationInitialization.Type;

export const principalOwner = (
	principal: null | undefined | { readonly pluginRevision: null | { readonly id: string } },
) => definitionOwner(principal?.pluginRevision?.id ?? null);

/** The catalog namespace of messages a script produces: its plugin's, or the kernel's for kernel scripts. */
export const principalMessageNamespace = (
	principal: Pick<ScriptExecutionPrincipal, "kernelScript" | "pluginRevision">,
): null | string =>
	principal.pluginRevision?.id ?? (principal.kernelScript === true ? KERNEL_NAMESPACE : null);

export const ScriptExecutionPrincipal = Schema.Struct({
	scriptId: SandboxScriptId,
	scriptSlug: Schema.String,
	contentHash: Schema.String,
	metadata: SandboxScriptMetadata,
	subject: SandboxExecutionSubject,
	providerId: Schema.NullOr(SandboxProviderId),
	kernelScript: Schema.optional(Schema.Literal(true)),
	pluginRevision: Schema.NullOr(ScriptPluginRevision),
	initialization: Schema.optional(ScriptInstallationInitialization),
}).pipe(
	Schema.check(
		Schema.makeFilter((principal) => {
			const { subject, pluginRevision } = principal;
			if (
				(subject.type === "agent" || subject.type === "plugin-build") &&
				(pluginRevision !== null || principal.kernelScript || principal.providerId !== null)
			) {
				return "Agent and plugin build executions cannot own plugin or kernel authority";
			}
			if (
				principal.initialization &&
				(subject.type !== "user" ||
					pluginRevision === null ||
					principal.metadata.kind !== "operation")
			) {
				return "Installation initialization requires a pinned user bootstrap script";
			}
			if (principal.kernelScript === true && pluginRevision !== null) {
				return "Kernel identity cannot accompany a plugin revision";
			}
			if (
				subject.type === "automation-run" &&
				(subject.pluginId !== (pluginRevision?.id ?? null) ||
					subject.pluginRevisionId !== (pluginRevision?.revisionId ?? null) ||
					subject.pluginConfigRevisionId !== (pluginRevision?.configRevisionId ?? null))
			) {
				return "Automation ownership must match the exact plugin and config pin";
			}
			const userId = sandboxSubjectUserId(subject);
			return (
				pluginRevision === null ||
				(pluginRevision.scope === "system"
					? pluginRevision.ownerId === null
					: pluginRevision.ownerId !== null && pluginRevision.ownerId === userId) ||
				"Plugin ownership must match the execution user"
			);
		}),
	),
);

export type ScriptExecutionPrincipal = Schema.Schema.Type<typeof ScriptExecutionPrincipal>;

/** Whether the run is a dry run of its owner's plugin draft, whose changes are never written. */
export const isDryRunSubject = (subject: ScriptExecutionPrincipal["subject"]) =>
	subject.type === "user" && subject.dryRun === true;

/** The revision whose declarations a script reads: its pinned plugin revision, a draft in a dry run. */
export const principalDefinitionReadContext = (
	principal: Pick<ScriptExecutionPrincipal, "subject" | "pluginRevision">,
) =>
	principal.pluginRevision === null
		? undefined
		: {
				pluginId: principal.pluginRevision.id,
				pluginRevisionId: principal.pluginRevision.revisionId,
				...(isDryRunSubject(principal.subject) ? { draft: true as const } : {}),
			};

export const isUserBootstrapPrincipal = (principal: ScriptExecutionPrincipal) =>
	principal.metadata.kind === "operation" &&
	principal.pluginRevision?.userBootstrapScriptSlugs.includes(principal.scriptSlug) === true;

export const decodeScriptExecutionPrincipal = (principal: SandboxPrincipal) =>
	Schema.decodeUnknownEffect(ScriptExecutionPrincipal)(principal).pipe(
		Effect.mapError(
			() =>
				new SandboxRunError({
					kind: "invalid-input",
					message: "Sandbox execution principal is invalid",
				}),
		),
	);
