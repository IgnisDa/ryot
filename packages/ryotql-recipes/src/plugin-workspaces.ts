import { PluginDiagnostic, PluginMessageCatalogs } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginDraftRevision } from "@ryot-io/contract/modules/plugins/workspaces";
import {
	PluginId,
	PluginPackageId,
	PluginPackageSegment,
	PluginRevisionId,
} from "@ryot-io/contract/schema/brands";
import { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	and,
	ascending,
	column,
	defineRecipe,
	descending,
	eq,
	join,
	type Recipe,
	selectedField,
	selectedOptionalRow,
	selectedRow,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { Result, Schema } from "effect";

const plugin = table("plugin", "plugin");
const workspace = table("pluginWorkspace", "workspace");
const file = table("pluginWorkspaceFile", "file");
const user = table("user", "user");

const LastBuild = Schema.Struct({
	draftRevision: PluginDraftRevision,
	diagnostics: Schema.Array(PluginDiagnostic),
	status: Schema.Literals(["built", "failed"]),
});

const pluginParameter = {
	type: "string",
	description: "Query argument",
	validation: { required: true },
	label: kernelMessage("recipe.parameter.plugin"),
} as const;

type WorkspaceRow = {
	readonly status: string;
	readonly pluginId: PluginId;
	readonly previewable: boolean;
	readonly draftRevision: number;
	readonly builtContentHash: null | string;
	readonly builtDraftRevision: null | number;
	readonly lastBuild: null | typeof LastBuild.Type;
	readonly builtRevisionId: null | PluginRevisionId;
	readonly activeRevisionId: null | PluginRevisionId;
};

/** The build of a workspace's current draft revision, if it has one. */
const draftBuild = (row: WorkspaceRow) => {
	const { pluginId, draftRevision, builtRevisionId } = row;
	if (row.lastBuild?.draftRevision === draftRevision && row.lastBuild.status === "failed") {
		return { status: "failed" as const, diagnostics: row.lastBuild.diagnostics };
	}
	if (
		builtRevisionId === null ||
		row.builtContentHash === null ||
		row.builtDraftRevision !== draftRevision
	) {
		return { status: "unbuilt" as const };
	}
	return {
		status: "built" as const,
		contentHash: row.builtContentHash,
		isActive: row.status === "active" && builtRevisionId === row.activeRevisionId,
		preview: row.previewable ? { pluginId, draftRevision, revisionId: builtRevisionId } : null,
	};
};

/**
 * The caller's plugin workspaces, most recently changed first, each with the build of its current
 * draft revision: failed with its diagnostics, built with its content hash, the preview it can open and
 * whether it is the plugin's active revision, or not built yet. A plugin uninstalled before its draft was created
 * keeps its last revision but is not activated, so its workspace lists as a draft. A workspace's name and icon are its built
 * revision's, with the catalogs that render the name.
 */
export const pluginWorkspacesRecipe = defineRecipe({
	map: ({ workspaces }) =>
		Result.succeed({
			...workspaces,
			items: workspaces.items.map((row) => ({
				icon: row.icon,
				name: row.name,
				build: draftBuild(row),
				pluginId: row.pluginId,
				packageId: row.packageId,
				nameCatalogs: row.nameCatalogs,
				draftRevision: row.draftRevision,
				isActivated: row.status === "active",
			})),
		}),
	queries: {
		workspaces: selectedRows(workspace, {
			limit: 20,
			maxLimit: 1000,
			joins: [join("inner", plugin, eq(column(plugin, "id"), column(workspace, "pluginId")))],
			orderBy: [
				descending(column(workspace, "updatedAt")),
				ascending(column(workspace, "pluginId")),
			],
			selection: {
				status: selectedField(column(plugin, "status"), Schema.String),
				pluginId: selectedField(column(workspace, "pluginId"), PluginId),
				packageId: selectedField(column(plugin, "packageId"), PluginPackageId),
				name: selectedField(column(workspace, "name"), Schema.NullOr(Message)),
				icon: selectedField(column(workspace, "icon"), Schema.NullOr(Schema.String)),
				previewable: selectedField(column(workspace, "previewable"), Schema.Boolean),
				lastBuild: selectedField(column(workspace, "lastBuild"), Schema.NullOr(LastBuild)),
				draftRevision: selectedField(column(workspace, "draftRevision"), PluginDraftRevision),
				nameCatalogs: selectedField(
					column(workspace, "nameCatalogs"),
					Schema.NullOr(PluginMessageCatalogs),
				),
				activeRevisionId: selectedField(
					column(plugin, "activeRevisionId"),
					Schema.NullOr(PluginRevisionId),
				),
				builtContentHash: selectedField(
					column(workspace, "builtContentHash"),
					Schema.NullOr(Schema.String),
				),
				builtRevisionId: selectedField(
					column(workspace, "builtRevisionId"),
					Schema.NullOr(PluginRevisionId),
				),
				builtDraftRevision: selectedField(
					column(workspace, "builtDraftRevision"),
					Schema.NullOr(PluginDraftRevision),
				),
			},
		}),
	},
});

export type PluginWorkspacesPage = Recipe.Success<typeof pluginWorkspacesRecipe>;

/** The paths of a workspace's files, in path order, and whether each is text. */
export const pluginWorkspaceFilesRecipe = (() => {
	const recipeParameters = parameters({ fields: { pluginId: pluginParameter } });
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ files }) => Result.succeed(files),
		queries: {
			files: selectedRows(file, {
				limit: 100,
				maxLimit: 1000,
				orderBy: [ascending(column(file, "path"))],
				where: eq(column(file, "pluginId"), recipeParameters.value("pluginId")),
				selection: {
					path: selectedField(column(file, "path"), Schema.String),
					isText: selectedField(column(file, "isText"), Schema.Boolean),
				},
			}),
		},
	});
})();

export type PluginWorkspaceFilesPage = Recipe.Success<typeof pluginWorkspaceFilesRecipe>;

/** One workspace file's text, `null` when it isn't text. */
export const pluginWorkspaceFileRecipe = (() => {
	const recipeParameters = parameters({
		fields: {
			pluginId: pluginParameter,
			path: {
				type: "string",
				description: "Query argument",
				validation: { required: true },
				label: kernelMessage("recipe.parameter.file"),
			},
		},
	});
	return defineRecipe({
		parameters: recipeParameters.schema,
		map: ({ file: row }) => Result.succeed(row),
		queries: {
			file: selectedOptionalRow(file, {
				orderBy: [ascending(column(file, "path"))],
				where: and(
					eq(column(file, "pluginId"), recipeParameters.value("pluginId")),
					eq(column(file, "path"), recipeParameters.value("path")),
				),
				selection: {
					path: selectedField(column(file, "path"), Schema.String),
					text: selectedField(column(file, "text"), Schema.NullOr(Schema.String)),
				},
			}),
		},
	});
})();

/** The caller's plugin publisher, if chosen, and whether they can still change it. */
export const pluginPublisherRecipe = defineRecipe({
	map: ({ user: current }) => Result.succeed(current),
	queries: {
		user: selectedRow(user, {
			selection: {
				canChange: selectedField(column(user, "canChangePluginPublisher"), Schema.Boolean),
				publisher: selectedField(
					column(user, "pluginPublisher"),
					Schema.NullOr(PluginPackageSegment),
				),
			},
		}),
	},
});

export type PluginPublisher = Recipe.Success<typeof pluginPublisherRecipe>;
