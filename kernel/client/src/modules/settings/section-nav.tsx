import { useT } from "@ryot-io/i18n/react";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";

import { activateLink } from "#/modules/navigation/link-activation";
import {
	settingsGroups,
	type SettingsSection,
	type SettingsSectionSlug,
} from "#/modules/settings/sections";
import { upgradeRecordCount, useUpgradeSummary } from "#/modules/upgrade-report/service";

type SettingsSectionNavProps = {
	readonly variant: "index" | "sidebar";
	readonly active: null | SettingsSectionSlug;
	readonly onSelect: (section: SettingsSection) => void | Promise<void>;
};

export function SettingsSectionNav(props: SettingsSectionNavProps) {
	const t = useT();
	const isIndex = props.variant === "index";
	const upgradeTotals = useUpgradeSummary().data?.totals;
	const hasUpgradeReport = upgradeTotals !== undefined && upgradeRecordCount(upgradeTotals) > 0;
	return (
		<div className={clsx("flex flex-col", isIndex ? "gap-6" : "gap-4")}>
			{settingsGroups.map((group) => (
				<div
					role="group"
					key={group.label.key}
					aria-label={t(group.label)}
					className={clsx("flex flex-col", isIndex ? "gap-2" : "gap-1")}
				>
					<span
						className={clsx("text-label font-semibold text-text-muted", isIndex ? "px-4" : "px-3")}
					>
						{t(group.label)}
					</span>
					<div
						className={clsx(
							"flex flex-col",
							isIndex
								? "divide-y divide-border overflow-hidden rounded-lg border border-border-card bg-surface"
								: "gap-1",
						)}
					>
						{group.sections
							.filter((section) => section.slug !== "upgrade-report" || hasUpgradeReport)
							.map((section) => {
								const isActive = section.slug === props.active;
								return (
									<a
										key={section.slug}
										href={section.path}
										aria-current={isActive ? "page" : undefined}
										onClick={activateLink(() => props.onSelect(section))}
										className={clsx(
											"flex items-center gap-3 text-body",
											isIndex ? "min-h-13 px-4" : "min-h-11 rounded-lg px-3",
											isActive && "bg-nav-indicator text-text",
											!isActive && "hover:bg-surface-2",
											!isActive && (isIndex ? "text-text" : "text-text-muted"),
										)}
									>
										<AppIcon name={section.icon} className="text-text-muted" />
										<span className="flex-1">{t(section.label)}</span>
										{isIndex && <AppIcon name="chevron-right" className="text-text-subtle" />}
									</a>
								);
							})}
					</div>
				</div>
			))}
		</div>
	);
}
