import { kernelMessage } from "@ryot-io/kernel-messages/message";

import { ASSISTANT_NAME } from "#/modules/assistant/presentation";

export const settingsGroups = [
	{
		label: kernelMessage("client.settings.group.you"),
		sections: [
			{
				slug: "preferences",
				icon: "sliders-horizontal",
				path: "/settings/preferences",
				label: kernelMessage("client.settings.section.preferences"),
			},
			{
				icon: "puzzle",
				slug: "plugins",
				path: "/settings/plugins",
				label: kernelMessage("client.settings.section.plugins"),
			},
			{
				icon: "list",
				slug: "trackers",
				path: "/trackers",
				label: kernelMessage("client.trackers.title"),
			},
			{
				icon: "grid",
				slug: "applications",
				path: "/applications",
				label: kernelMessage("client.apps.title"),
			},
			{
				icon: "user",
				slug: "account",
				path: "/settings/account",
				label: kernelMessage("client.settings.section.account"),
			},
			{
				icon: "clock",
				slug: "reminders",
				path: "/settings/reminders",
				label: kernelMessage("client.settings.section.reminders"),
			},
			{
				icon: "eye-off",
				slug: "hidden-titles",
				path: "/settings/hidden-titles",
				label: kernelMessage("client.settings.section.hidden-titles"),
			},
		],
	},
	{
		label: kernelMessage("client.settings.group.connections"),
		sections: [
			{
				slug: "assistant",
				icon: "message-circle",
				path: "/settings/assistant",
				label: kernelMessage("client.settings.section.assistant", { name: ASSISTANT_NAME }),
			},
			{
				icon: "globe",
				slug: "integrations",
				path: "/settings/integrations",
				label: kernelMessage("client.settings.section.integrations"),
			},
			{
				icon: "inbox",
				slug: "notification-channels",
				path: "/settings/notification-channels",
				label: kernelMessage("client.settings.section.notification-channels"),
			},
			{
				slug: "access",
				icon: "key-round",
				path: "/settings/access",
				label: kernelMessage("client.settings.section.access"),
			},
		],
	},
	{
		label: kernelMessage("client.settings.group.data"),
		sections: [
			{
				slug: "import-data",
				icon: "clipboard-list",
				path: "/settings/import-data",
				label: kernelMessage("client.settings.section.import-data"),
			},
			{
				icon: "archive",
				slug: "backups",
				path: "/settings/backups",
				label: kernelMessage("client.settings.section.backups"),
			},
			{
				icon: "history",
				slug: "upgrade-report",
				path: "/settings/upgrade-report",
				label: kernelMessage("client.settings.section.upgrade-report"),
			},
		],
	},
	{
		label: kernelMessage("client.settings.group.server"),
		sections: [
			{
				icon: "crown",
				slug: "administration",
				path: "/settings/administration",
				label: kernelMessage("client.instance-admin.shell.title"),
			},
			{
				icon: "sparkles",
				slug: "whats-new",
				path: "/settings/whats-new",
				label: kernelMessage("client.release-notes.title"),
			},
		],
	},
] as const;

export type SettingsSection = (typeof settingsGroups)[number]["sections"][number];

const settingsSections = settingsGroups.flatMap(
	(group): readonly SettingsSection[] => group.sections,
);
export type SettingsSectionSlug = SettingsSection["slug"];

/** Where a plugin's own preferences open from its entry under Plugins. */
const PLUGIN_PREFERENCES_PATH = "/settings/plugin-preferences/";

const matchesSection = (pathname: string, section: SettingsSection) =>
	pathname === section.path ||
	pathname.startsWith(`${section.path}/`) ||
	(section.slug === "plugins" && pathname.startsWith(PLUGIN_PREFERENCES_PATH));

export const activeSettingsSection = (pathname: string): null | SettingsSectionSlug =>
	settingsSections.find((section) => matchesSection(pathname, section))?.slug ?? null;
