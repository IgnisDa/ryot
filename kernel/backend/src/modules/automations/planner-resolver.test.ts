import { describe, expect } from "bun:test";

import { AutomationTrigger } from "@ryot-io/contract/modules/automations/lifecycle";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { triggerFixture } from "./lifecycle.test-support";
import { type HookDependencyPlugin, hookTargetOwner, matchesTarget } from "./planner-resolver";

const matches = (
	pluginId: null | PluginId,
	target: Parameters<typeof matchesTarget>[1],
	trigger: AutomationTrigger,
	plugins: ReadonlyArray<HookDependencyPlugin> = [],
) =>
	trigger.payload !== null &&
	matchesTarget(hookTargetOwner(pluginId, target, plugins), target, trigger.payload);

const first = PluginId.make("owner-a");
const second = PluginId.make("owner-b");
const eventChange = (pluginId: null | PluginId, entitySchemaSlug = "bottle") => ({
	resource: "event",
	category: "change",
	operation: "create",
	after: {
		id: "event",
		properties: {},
		entitySchemaSlug,
		entityId: "entity",
		sessionEntityId: null,
		eventSchemaSlug: "tasted",
		eventSchemaPluginId: pluginId,
		entitySchemaPluginId: pluginId,
		createdAt: "2026-10-13T00:00:00.000Z",
		updatedAt: "2026-10-13T00:00:00.000Z",
		occurredAt: "2026-10-13T00:00:00.000Z",
	},
});
const eventTarget = {
	resource: "event",
	operation: "create",
	owner: { kind: "self" },
	eventSchemaSlug: "tasted",
	entitySchemaSlug: "bottle",
} as const;

describe("owner-qualified hook matching", () => {
	it.effect(
		"matches kernel targets without treating equal plugin names as kernel ownership",
		() =>
			Effect.gen(function* () {
				const target = {
					resource: "event",
					operation: "create",
					owner: { kind: "kernel" },
					entitySchemaSlug: "collection",
					eventSchemaSlug: "add-entity-to-collection",
				} as const;
				const payload = eventChange(null, "collection");
				const kernel = yield* Schema.decodeUnknownEffect(AutomationTrigger)({
					...triggerFixture(),
					kind: { resource: "event", category: "change", operation: "create" },
					payload: {
						...payload,
						after: { ...payload.after, eventSchemaSlug: target.eventSchemaSlug },
					},
				});
				expect(matches(first, target, kernel)).toBe(true);
				const plugin = yield* Schema.decodeUnknownEffect(AutomationTrigger)({
					...kernel,
					payload: {
						...payload,
						after: {
							...payload.after,
							eventSchemaPluginId: first,
							entitySchemaPluginId: first,
							eventSchemaSlug: target.eventSchemaSlug,
						},
					},
				});
				expect(matches(first, target, plugin)).toBe(false);
				const local = { ...target, owner: { kind: "self" } } as const;
				expect(matches(first, local, plugin)).toBe(true);
				expect(matches(second, local, plugin)).toBe(false);
				expect(matches(first, local, kernel)).toBe(false);
			}),
		testTimeout,
	);
	it("does not substitute another plugin or kernel owner for a same-named signal", () => {
		const target = {
			operation: "emit",
			resource: "signal",
			owner: { kind: "self" },
			signalSchemaSlug: "fixture.signal",
		} as const;
		expect(matches(first, target, triggerFixture("signal", first))).toBe(true);
		expect(matches(second, target, triggerFixture("signal", first))).toBe(false);
		expect(matches(null, target, triggerFixture("signal", first))).toBe(false);
	});
	it.effect(
		"requires the stored event owner and parent entity schema",
		() =>
			Effect.gen(function* () {
				const trigger = yield* Schema.decodeUnknownEffect(AutomationTrigger)({
					...triggerFixture(),
					payload: eventChange(first),
					kind: { resource: "event", category: "change", operation: "create" },
				});
				expect(matches(first, eventTarget, trigger)).toBe(true);
				expect(matches(second, eventTarget, trigger)).toBe(false);
				expect(matches(first, { ...eventTarget, entitySchemaSlug: "distillery" }, trigger)).toBe(
					false,
				);
			}),
		testTimeout,
	);
	it.effect(
		"matches captured batch evidence only when that owner has a matching item",
		() =>
			Effect.gen(function* () {
				const trigger = yield* Schema.decodeUnknownEffect(AutomationTrigger)({
					...triggerFixture(),
					kind: { resource: "event", category: "change", operation: "batch" },
					payload: {
						resource: "event",
						category: "change",
						operation: "batch",
						items: [eventChange(first), eventChange(second, "distillery")],
					},
				});
				expect(matches(first, eventTarget, trigger)).toBe(true);
				expect(matches(second, eventTarget, trigger)).toBe(false);
			}),
		testTimeout,
	);
	it.effect(
		"matches a dependency's data only through the user's plugin with that package",
		() =>
			Effect.gen(function* () {
				const dependency = {
					scope: "user",
					packageId: PluginPackageId.make("test/library"),
				} as const;
				const target = { ...eventTarget, owner: { kind: "package", ...dependency } } as const;
				const trigger = yield* Schema.decodeUnknownEffect(AutomationTrigger)({
					...triggerFixture(),
					payload: eventChange(second),
					kind: { resource: "event", category: "change", operation: "create" },
				});
				const library = { ...dependency, id: second };
				expect(matches(first, target, trigger, [library])).toBe(true);
				expect(matches(first, target, trigger)).toBe(false);
				expect(matches(first, target, trigger, [{ ...library, scope: "system" }])).toBe(false);
				expect(matches(first, target, trigger, [{ ...library, id: first }])).toBe(false);
			}),
		testTimeout,
	);
	it.effect(
		"matches kernel collection membership updates",
		() =>
			Effect.gen(function* () {
				const membership = {
					id: "membership",
					sourceEntityId: "member",
					targetEntityId: "collection",
					properties: { notes: "first" },
					relationshipSchemaPluginId: null,
					relationshipSchemaSlug: "member-of",
					createdAt: "2026-10-13T00:00:00.000Z",
					updatedAt: "2026-10-13T00:00:00.000Z",
				};
				const trigger = yield* Schema.decodeEffect(AutomationTrigger)({
					...triggerFixture(),
					kind: { category: "change", operation: "update", resource: "relationship" },
					payload: {
						category: "change",
						before: membership,
						operation: "update",
						resource: "relationship",
						after: { ...membership, properties: { notes: "second" } },
					},
				});
				const target = {
					operation: "update",
					resource: "relationship",
					owner: { kind: "kernel" },
					relationshipSchemaSlug: "member-of",
				} as const;
				expect(matches(first, target, trigger)).toBe(true);
				expect(matches(first, { ...target, operation: "create" }, trigger)).toBe(false);
				expect(matches(first, { ...target, owner: { kind: "self" } }, trigger)).toBe(false);
			}),
		testTimeout,
	);
});
