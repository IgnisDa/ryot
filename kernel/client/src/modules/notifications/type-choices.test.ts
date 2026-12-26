import { describe, expect, it } from "bun:test";

import { kernelNotificationType } from "@ryot-io/contract/modules/notifications/types";
import { PluginId } from "@ryot-io/contract/schema/brands";

import {
	isNotificationTypeOn,
	notificationTypeGroups,
	withNotificationType,
} from "#/modules/notifications/type-choices";

const tasks = PluginId.make("tasks");
const journal = PluginId.make("journal");
const named = (namespace: string, key: string) => ({ key, namespace });
const signal = (pluginId: null | PluginId, slug: string) => ({
	slug,
	pluginId,
	name: named(pluginId ?? "kernel", slug),
	pluginName: pluginId === null ? null : named(pluginId, "plugin.name"),
});

describe("notification choices", () => {
	it("lists the kernel's notifications, then each plugin's under its name", () => {
		const groups = notificationTypeGroups([
			signal(tasks, "due"),
			signal(null, "integration.disabled"),
			signal(journal, "entry.created"),
			signal(tasks, "overdue"),
		]);

		expect(
			groups.map(({ types, pluginId }) => [pluginId, types.map(({ type }) => type.slug)]),
		).toEqual([
			[null, ["reminder.due", "plugin.update-pending", "integration.disabled"]],
			[journal, ["entry.created"]],
			[tasks, ["due", "overdue"]],
		]);
		expect(groups.at(-1)?.name).toEqual(named(tasks, "plugin.name"));
	});

	it("switches one type off and on without touching another plugin's type of the same name", () => {
		const due = { slug: "due", pluginId: tasks };
		const other = { slug: "due", pluginId: journal };
		const off = withNotificationType([other], due, false);

		expect(isNotificationTypeOn(off, due)).toBe(false);
		expect(withNotificationType(off, due, true)).toEqual([other]);
		expect(isNotificationTypeOn(off, kernelNotificationType("reminder.due"))).toBe(true);
	});
});
