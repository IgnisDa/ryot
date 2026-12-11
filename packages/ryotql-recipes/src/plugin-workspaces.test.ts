import { expect, it } from "bun:test";

import { Result } from "effect";

import { pluginWorkspacesRecipe } from "./plugin-workspaces";
import { bindRecipe, rowsResponse } from "./test-utils";

const pageInfo = { limit: 20, hasMore: false, nextCursor: null };

const row = (overrides: Readonly<Record<string, unknown>>) => ({
	icon: "puzzle",
	status: "active",
	draftRevision: 3,
	previewable: true,
	nameCatalogs: null,
	pluginId: "plugin-1",
	builtDraftRevision: 3,
	packageId: "test/plugin",
	builtRevisionId: "built",
	activeRevisionId: "active",
	builtContentHash: "built-hash",
	name: { key: "plugin.name", namespace: "plugin-1" },
	lastBuild: { status: "built", diagnostics: [], draftRevision: 3 },
	...overrides,
});

const builds = (rows: readonly Readonly<Record<string, unknown>>[]) =>
	Result.getOrThrow(
		bindRecipe(pluginWorkspacesRecipe).decode(rowsResponse("workspaces", rows, pageInfo)),
	).items.map(({ build, isActivated }) => ({ build, isActivated }));

const diagnostic = { code: "TS2304", phase: "compile", severity: "error", message: "Missing" };

it("reports the build of each workspace's current draft revision", () => {
	expect(
		builds([
			row({}),
			row({ previewable: false, builtRevisionId: "active", builtContentHash: "active-hash" }),
			row({
				draftRevision: 4,
				lastBuild: { status: "failed", draftRevision: 4, diagnostics: [diagnostic] },
			}),
			row({ draftRevision: 4 }),
			row({
				status: "pending",
				builtRevisionId: null,
				activeRevisionId: null,
				builtContentHash: null,
				builtDraftRevision: null,
				lastBuild: { status: "failed", draftRevision: 2, diagnostics: [diagnostic] },
			}),
			row({ status: "inactive", builtRevisionId: "active", builtContentHash: "active-hash" }),
		]),
	).toEqual<unknown>([
		{
			isActivated: true,
			build: {
				isActive: false,
				status: "built",
				contentHash: "built-hash",
				preview: { draftRevision: 3, revisionId: "built", pluginId: "plugin-1" },
			},
		},
		{
			isActivated: true,
			build: { preview: null, isActive: true, status: "built", contentHash: "active-hash" },
		},
		{ isActivated: true, build: { status: "failed", diagnostics: [diagnostic] } },
		{ isActivated: true, build: { status: "unbuilt" } },
		{ isActivated: false, build: { status: "unbuilt" } },
		{
			isActivated: false,
			build: {
				isActive: false,
				status: "built",
				contentHash: "active-hash",
				preview: { draftRevision: 3, revisionId: "active", pluginId: "plugin-1" },
			},
		},
	]);
});
