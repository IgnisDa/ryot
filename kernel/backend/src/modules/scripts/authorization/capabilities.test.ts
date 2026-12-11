import { describe, expect, it } from "bun:test";

import {
	POLICY_SAFE_SANDBOX_CAPABILITIES,
	SANDBOX_HOST_CAPABILITIES,
} from "@ryot-io/contract/modules/scripts/wire";
import {
	PluginConfigRevisionId,
	PluginId,
	PluginPackageId,
	PluginRevisionId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import {
	automationRunSubject,
	policyRunSubject,
} from "@ryot-io/sandbox/host/run-input.test-support";
import { Effect } from "effect";

import {
	DRY_RUN_SANDBOX_CAPABILITIES,
	isSandboxCapabilityAllowed,
	requireSandboxCapabilityInput,
} from "./capabilities";
import { emptyScriptsDigest, makeSubjectRunInput } from "./principal.test-support";

const pluginRevision = () => ({
	ownerId: null,
	workflowScripts: {},
	scope: "system" as const,
	userBootstrapScriptSlugs: [],
	id: PluginId.make("plugin_1"),
	scriptsDigest: emptyScriptsDigest,
	packageId: PluginPackageId.make("test/fixture"),
	revisionId: PluginRevisionId.make("revision_1"),
	configRevisionId: PluginConfigRevisionId.make("config_1"),
	configSchema: { fields: {}, unknownKeys: "strict" as const },
});

describe("requireSandboxCapabilityInput", () => {
	it("confines agent authority to diagnostics and capability calls", () => {
		const input = makeSubjectRunInput({
			type: "agent",
			accessClass: "standard",
			userId: UserId.make("agent-user"),
		});
		for (const capability of SANDBOX_HOST_CAPABILITIES) {
			expect(isSandboxCapabilityAllowed(input, capability)).toBe(
				["log", "span", "invokeCapability"].includes(capability),
			);
		}
	});

	it("classifies every host capability as allowed or refused for dry runs", () => {
		const refused = [
			"setCachedValue",
			"invokeCapability",
			"verifyManagedAssets",
			"claimPersistentValue",
			"invalidateOAuthAccessToken",
		];
		const classified = [...DRY_RUN_SANDBOX_CAPABILITIES, ...refused];
		expect(classified).toHaveLength(SANDBOX_HOST_CAPABILITIES.length);
		expect(new Set(classified)).toEqual(new Set(SANDBOX_HOST_CAPABILITIES));
	});

	it("refuses dry runs every capability outside their allowlist, naming the dry run", () => {
		const userId = UserId.make("user_1");
		const user = makeSubjectRunInput({ userId, type: "user" });
		const dryRun = makeSubjectRunInput({ userId, type: "user", dryRun: true });
		for (const capability of SANDBOX_HOST_CAPABILITIES) {
			expect(isSandboxCapabilityAllowed(dryRun, capability)).toBe(
				isSandboxCapabilityAllowed(user, capability) &&
					DRY_RUN_SANDBOX_CAPABILITIES.some((allowed) => allowed === capability),
			);
		}
		expect(isSandboxCapabilityAllowed(dryRun, "httpCall")).toBe(true);
		const rejected = Effect.runSync(
			Effect.flip(requireSandboxCapabilityInput(dryRun, "setCachedValue")),
		);
		expect(rejected).toEqual({
			message: "setCachedValue is not available to dry runs",
			data: { operation: "setCachedValue", code: "unavailable-operation" },
		});
	});

	it("gives plugin builds no capabilities", () => {
		const input = makeSubjectRunInput({ type: "plugin-build", userId: UserId.make("build-owner") });
		for (const capability of SANDBOX_HOST_CAPABILITIES) {
			expect(isSandboxCapabilityAllowed(input, capability)).toBe(false);
		}
	});

	it("limits projection processors to declared read-only capabilities", () => {
		const userId = UserId.make("user_1");
		const subject = { userId, type: "projection" as const };
		const input = makeSubjectRunInput(subject);
		for (const capability of SANDBOX_HOST_CAPABILITIES) {
			expect(isSandboxCapabilityAllowed(input, capability)).toBe(
				POLICY_SAFE_SANDBOX_CAPABILITIES.some((safe) => safe === capability),
			);
		}
		expect(
			isSandboxCapabilityAllowed(
				makeSubjectRunInput(subject, null, { capabilities: [] }),
				"executeRyotql",
			),
		).toBe(false);
		const rejected = Effect.runSync(Effect.flip(requireSandboxCapabilityInput(input, "httpCall")));
		expect(rejected.data).toEqual({ operation: "httpCall", code: "unavailable-operation" });
	});

	it("gives shared-screen visitors their owner's reads but no integrations", () => {
		const input = makeSubjectRunInput({
			plugins: [],
			language: null,
			type: "publication-visitor",
			userId: UserId.make("user_1"),
		});
		const allowed = SANDBOX_HOST_CAPABILITIES.filter((capability) =>
			isSandboxCapabilityAllowed(input, capability),
		);
		expect(allowed).toEqual([
			"log",
			"span",
			"getCachedValue",
			"getPluginConfig",
			"getUserPreferences",
			"getUserSettings",
			"executeRyotql",
		]);
	});

	it("limits before runs to declared policy-safe capabilities", () => {
		const input = makeSubjectRunInput(policyRunSubject(UserId.make("user_1")));
		for (const capability of SANDBOX_HOST_CAPABILITIES) {
			expect(isSandboxCapabilityAllowed(input, capability)).toBe(
				POLICY_SAFE_SANDBOX_CAPABILITIES.some((safe) => safe === capability),
			);
		}
	});

	it("applies system restrictions to system automation runs", () => {
		const input = makeSubjectRunInput(
			{
				...automationRunSubject(null),
				pluginId: pluginRevision().id,
				pluginRevisionId: pluginRevision().revisionId,
				pluginConfigRevisionId: pluginRevision().configRevisionId,
			},
			null,
			{ kind: "automation" },
			{ pluginRevision: pluginRevision() },
		);
		expect(isSandboxCapabilityAllowed(input, "executeRyotql")).toBe(true);
		expect(isSandboxCapabilityAllowed(input, "getEntitlements")).toBe(false);
		expect(isSandboxCapabilityAllowed(input, "getOAuthAccessToken")).toBe(false);
	});
	it("returns input when subject and metadata satisfy capability policy", () => {
		const input = makeSubjectRunInput({ type: "user", userId: UserId.make("user_1") });
		expect(
			Effect.runSync(requireSandboxCapabilityInput(input, "getUserPreferences")),
		).toBe<unknown>(input);
		expect(
			Effect.runSync(requireSandboxCapabilityInput(input, "getOAuthAccessToken")),
		).toBe<unknown>(input);
	});

	it("limits Pro availability and managed asset verification to user-owned runs", () => {
		const userId = UserId.make("user_1");
		const user = makeSubjectRunInput({ userId, type: "user" });
		const automation = makeSubjectRunInput(automationRunSubject(userId));
		const before = makeSubjectRunInput(policyRunSubject(userId));
		const system = makeSubjectRunInput({ type: "system" });

		for (const capability of ["getEntitlements", "verifyManagedAssets"] as const) {
			expect(isSandboxCapabilityAllowed(user, capability)).toBe(true);
			expect(isSandboxCapabilityAllowed(automation, capability)).toBe(true);
			expect(isSandboxCapabilityAllowed(before, capability)).toBe(false);
			expect(isSandboxCapabilityAllowed(system, capability)).toBe(false);
		}
	});

	it("rejects direct-user-only capabilities for automation runs", () => {
		const failure = Effect.runSync(
			Effect.flip(
				requireSandboxCapabilityInput(
					makeSubjectRunInput(automationRunSubject(UserId.make("user_1"))),
					"getOAuthAccessToken",
				),
			),
		);
		expect(failure.message).toContain("available only to user executions");
		expect(failure.data).toEqual({
			code: "unavailable-operation",
			operation: "getOAuthAccessToken",
		});
	});

	it("limits system RyotQL access to approved metadata kinds", () => {
		const script = makeSubjectRunInput(
			{ type: "system" },
			null,
			{ kind: "operation" },
			{ pluginRevision: pluginRevision() },
		);
		expect(Effect.runSync(requireSandboxCapabilityInput(script, "executeRyotql"))).toBe<unknown>(
			script,
		);
		const automation = makeSubjectRunInput(
			{ type: "system" },
			null,
			{ kind: "automation" },
			{ pluginRevision: pluginRevision() },
		);
		expect(
			Effect.runSync(requireSandboxCapabilityInput(automation, "executeRyotql")),
		).toBe<unknown>(automation);
		expect(() =>
			Effect.runSync(
				requireSandboxCapabilityInput(
					makeSubjectRunInput(
						{ type: "system" },
						null,
						{ kind: "provider" },
						{ pluginRevision: pluginRevision() },
					),
					"executeRyotql",
				),
			),
		).toThrow("executeRyotql is not available to this system execution");
	});

	it("rejects elevated system paths outside a pinned system plugin", () => {
		for (const kind of ["operation", "automation"] as const) {
			expect(() =>
				Effect.runSync(
					requireSandboxCapabilityInput(
						makeSubjectRunInput({ type: "system" }, null, { kind }),
						"executeRyotql",
					),
				),
			).toThrow("executeRyotql system access requires a pinned system plugin script");
		}
		expect(() =>
			Effect.runSync(
				requireSandboxCapabilityInput(
					makeSubjectRunInput(
						{ type: "system" },
						null,
						{ kind: "operation" },
						{ pluginRevision: { ...pluginRevision(), scope: "user" } },
					),
					"executeRyotql",
				),
			),
		).toThrow("executeRyotql system access requires a pinned system plugin script");
	});
});
