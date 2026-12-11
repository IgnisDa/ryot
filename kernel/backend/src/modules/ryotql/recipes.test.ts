import { expect, test } from "bun:test";

import { apiKeysRecipe } from "@ryot-io/ryotql-recipes/api-keys";
import { backupRunRecipe, backupRunsRecipe } from "@ryot-io/ryotql-recipes/backups";
import { connectedAppsRecipe } from "@ryot-io/ryotql-recipes/connected-apps";
import {
	activeSignalSchemasRecipe,
	entityDefinitionsRecipe,
	relationshipDefinitionsRecipe,
} from "@ryot-io/ryotql-recipes/definitions";
import { importSourcesRecipe } from "@ryot-io/ryotql-recipes/import-sources";
import {
	instanceAdminUsersRecipe,
	migrationReportRecipe,
	userLifecycleOperationRecipe,
} from "@ryot-io/ryotql-recipes/instance-admin";
import { integrationProvidersRecipe } from "@ryot-io/ryotql-recipes/integration-providers";
import { integrationRecipe } from "@ryot-io/ryotql-recipes/integrations";
import { oauthConnectionStatusRecipe } from "@ryot-io/ryotql-recipes/oauth-connections";
import { pluginInstallationsRecipe } from "@ryot-io/ryotql-recipes/plugin-installations";
import { pluginPendingActivationsRecipe } from "@ryot-io/ryotql-recipes/plugin-pending-activations";
import {
	pluginPublisherRecipe,
	pluginWorkspaceFileRecipe,
	pluginWorkspaceFilesRecipe,
	pluginWorkspacesRecipe,
} from "@ryot-io/ryotql-recipes/plugin-workspaces";
import { storedValidationBranches } from "@ryot-io/ryotql-recipes/stored-validation";
import {
	passkeyCountRecipe,
	twoFactorStatusRecipe,
	userSettingsRecipe,
} from "@ryot-io/ryotql-recipes/user-settings";
import { Result } from "effect";

const userAccess = { type: "user", audience: "kernel", accessClass: "standard" } as const;
const adminAccess = { type: "admin" } as const;

const recipes = [
	["user settings", userSettingsRecipe.document, userAccess],
	["two-factor status", twoFactorStatusRecipe.document, userAccess],
	["passkey count", passkeyCountRecipe.document, userAccess],
	["OAuth connection status", oauthConnectionStatusRecipe.document, userAccess],
	["API keys", apiKeysRecipe.document, userAccess],
	["connected apps", connectedAppsRecipe.document, userAccess],
	["backup runs", backupRunsRecipe.document, userAccess],
	["backup run", backupRunRecipe.document, userAccess],
	["plugin installations", pluginInstallationsRecipe.document, userAccess],
	["plugin pending activations", pluginPendingActivationsRecipe.document, userAccess],
	["plugin workspaces", pluginWorkspacesRecipe.document, userAccess],
	["plugin workspace files", pluginWorkspaceFilesRecipe.document, userAccess],
	["plugin workspace file", pluginWorkspaceFileRecipe.document, userAccess],
	["plugin publisher", pluginPublisherRecipe.document, userAccess],
	["entities", entityDefinitionsRecipe.document, userAccess],
	["relationships", relationshipDefinitionsRecipe.document, userAccess],
	["active signals", activeSignalSchemasRecipe.document, userAccess],
	["import sources", importSourcesRecipe.document, userAccess],
	["integration providers", integrationProvidersRecipe.document, userAccess],
	["integration detail", integrationRecipe.document, userAccess],
	["instance admin users", instanceAdminUsersRecipe.document, adminAccess],
	["migration report", migrationReportRecipe.document, adminAccess],
	["user lifecycle operation", userLifecycleOperationRecipe.document, adminAccess],
] as const;

test.each(recipes)(
	"validates %s against the real catalog in its scope",
	(_name, document, scope) => {
		expect(Result.isSuccess(storedValidationBranches(document, [], scope))).toBe(true);
	},
);
