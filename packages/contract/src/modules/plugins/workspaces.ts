import { Schema } from "effect";

import { PluginId, PluginPackageId, PluginRevisionId } from "../../schema/brands";
import { PluginAuthorityChange } from "./authority";
import { PluginActivationApproval, PluginDiagnostic } from "./schemas";

/** The fence of a plugin workspace's draft: each write increments it. */
export const PluginDraftRevision = Schema.Int.check(Schema.isGreaterThan(0));

/** A workspace's draft as a write left it. */
export const PluginWorkspaceDraft = Schema.Struct({
	pluginId: PluginId,
	packageId: PluginPackageId,
	draftRevision: PluginDraftRevision,
});
export type PluginWorkspaceDraft = typeof PluginWorkspaceDraft.Type;

/** A workspace's built draft, as a preview of it names it. */
export const PluginDraftIdentity = Schema.Struct({
	pluginId: PluginId,
	revisionId: PluginRevisionId,
	draftRevision: PluginDraftRevision,
});
export type PluginDraftIdentity = typeof PluginDraftIdentity.Type;

/**
 * A build of a draft revision: the staged revision with what it may do that the active revision may
 * not, and its warnings, or why it failed.
 */
export const PluginWorkspaceBuild = Schema.Struct({
	pluginId: PluginId,
	draftRevision: PluginDraftRevision,
	build: Schema.Union([
		Schema.Struct({
			revisionId: PluginRevisionId,
			status: Schema.Literal("built"),
			warnings: Schema.Array(PluginDiagnostic),
			changes: Schema.Array(PluginAuthorityChange),
		}),
		Schema.Struct({
			status: Schema.Literal("failed"),
			diagnostics: Schema.Array(PluginDiagnostic),
		}),
	]),
});
export type PluginWorkspaceBuild = typeof PluginWorkspaceBuild.Type;

const activatedDraft = { pluginId: PluginId, draftRevision: PluginDraftRevision };

/**
 * An activation of a draft revision's build: active, or waiting for the owner's approval in Ryot of
 * the authority it adds and the stored data it changes.
 */
export const PluginWorkspaceActivation = Schema.Union([
	Schema.Struct({
		...activatedDraft,
		contentHash: Schema.String,
		status: Schema.Literal("active"),
	}),
	Schema.Struct({
		...activatedDraft,
		review: PluginActivationApproval,
		status: Schema.Literal("pending"),
	}),
]);
export type PluginWorkspaceActivation = typeof PluginWorkspaceActivation.Type;

/** The templates a workspace can start from. */
export const PluginTemplateName = Schema.Literals(["blank", "tracker", "screen", "provider"]);
export type PluginTemplateName = typeof PluginTemplateName.Type;
