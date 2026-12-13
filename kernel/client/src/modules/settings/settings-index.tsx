import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useNavigate } from "@tanstack/react-router";

import { SettingsSectionNav } from "#/modules/settings/section-nav";
import { settingsGroups } from "#/modules/settings/sections";
import { SettingsFrame } from "#/modules/settings/settings-frame";
import { useDesktopEffect } from "#/modules/shell/breakpoint";
import { HOME_HREF } from "#/modules/shell/destinations";

export function SettingsIndex() {
	const t = useT();
	const navigate = useNavigate();

	useDesktopEffect(
		() => void navigate({ replace: true, href: settingsGroups[0].sections[0].path }),
	);

	return (
		<SettingsFrame backFallbackHref={HOME_HREF} title={t(kernelMessage("client.settings.title"))}>
			<div data-testid="settings-index-sections">
				<SettingsSectionNav
					active={null}
					variant="index"
					onSelect={(section) => navigate({ href: section.path })}
				/>
			</div>
		</SettingsFrame>
	);
}
