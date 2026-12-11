import type { PluginTemplateName } from "@ryot-io/contract/modules/plugins/workspaces";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { CATALOG_MESSAGES_DIRECTORY } from "@ryot-io/plugin-kit/messages-module";
import { encodeJsonString } from "@ryot-io/ts-utils/json";

import { pluginTemplateSources } from "./templates.generated";

const TEMPLATE_PACKAGE_ID = encodeJsonString("template/plugin");
const NAME_ENTRY = /"plugin\.name": "(?:[^"\\]|\\.)*"/;
const SOURCE_CATALOG = `${CATALOG_MESSAGES_DIRECTORY}/${SOURCE_LOCALE}.json`;
const encoder = new TextEncoder();

const escapeApostrophes = (text: string) => text.replaceAll("'", "''");

/** ICU message text that renders `value` as written: apostrophes doubled, syntax quoted. */
const literalMessage = (value: string) => {
	const syntax = value.search(/[{}<>]/);
	return syntax === -1
		? escapeApostrophes(value)
		: `${escapeApostrophes(value.slice(0, syntax))}'${escapeApostrophes(value.slice(syntax))}'`;
};

/**
 * A template's source tree for a new plugin: `packageId` replaces the template's placeholder package
 * ID literal, and `name` becomes the plugin's English name message.
 */
export const renderPluginTemplate = (
	template: PluginTemplateName,
	input: { readonly name: string; readonly packageId: PluginPackageId },
): PluginSourceTree =>
	Object.fromEntries(
		Object.entries(pluginTemplateSources[template]).map(([path, source]) => {
			const named =
				path === SOURCE_CATALOG
					? source.replace(
							NAME_ENTRY,
							() => `"plugin.name": ${encodeJsonString(literalMessage(input.name))}`,
						)
					: source;
			return [
				path,
				encoder.encode(named.replaceAll(TEMPLATE_PACKAGE_ID, encodeJsonString(input.packageId))),
			];
		}),
	);
