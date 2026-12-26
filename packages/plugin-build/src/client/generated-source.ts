import { sortBy } from "@ryot-io/ts-utils/lodash";
import type { Path } from "effect";

import type { ClientPluginCompilerPackageExport, ClientPluginExportKind } from "./input";

export const GENERATED_VALIDATION = "__generated/validation.tsx";

const publicExportType = (kind: ClientPluginExportKind) => {
	if (kind === "analytics-section") {
		return "ComponentType<AnalyticsSectionProps>";
	}
	if (kind === "home-section") {
		return "ComponentType<HomeSectionProps>";
	}
	if (kind === "presentation") {
		return "EntityPresentationDefinition";
	}
	return kind === "component" ? "ComponentType<any>" : "ComponentType";
};

export const packageValidationSource = (
	publicExports: Readonly<Record<string, ClientPluginCompilerPackageExport>>,
) => {
	const imports = [
		`import type { ComponentType } from "react";`,
		`import type { AnalyticsSectionProps, EntityPresentationDefinition, HomeSectionProps } from "@ryot-io/plugin-client-sdk/plugin";`,
	];
	for (const [index, [, declaration]] of sortBy(
		Object.entries(publicExports),
		([name]) => name,
	).entries()) {
		imports.push(
			`import PublicExport${index} from ${JSON.stringify(`@ryot-internal/package-export-${index}`)};`,
		);
		imports.push(
			`const publicExport${index}: ${publicExportType(declaration.kind)} = PublicExport${index};`,
		);
		imports.push(`void publicExport${index};`);
	}
	return imports.join("\n");
};

const layerOrder = "@layer properties, theme, base, components, utilities;";

export const runtimeStylesheet = `${layerOrder}
@import "tailwindcss/theme.css" layer(theme) theme(static);
@import "tailwindcss/preflight.css" layer(base);
@import "@ryot-io/plugin-ui-sdk/theme.css";
@import "@ryot-io/brand/palette.css";
@import "@ryot-io/brand/app-fonts.css";
@layer base {
	html, body { height: 100%; margin: 0; overflow: hidden; -webkit-tap-highlight-color: transparent; }
	/* An inline frame is as tall as its content, so scrolling continues into the host page. Vertical
	   only: containing the x axis would disable the browser's own back-swipe. */
	html:not([data-inline]), html:not([data-inline]) body { overscroll-behavior-y: none; }
	html:not([data-inline]) [data-scroll-root] { overscroll-behavior-y: contain; }
	html:not([data-inline]) body { background: var(--bg); }
	body { font-family: var(--font-family-ui); }
	#app { height: 100%; overflow: hidden; position: relative; }
}`;

export const compilerStylesheet = (
	paths: Path.Path,
	reachableSources: readonly string[],
	sourcePath: string,
	generatedPath: string,
	clientSdkRoot: string,
	uiSdkRoot: string,
) => {
	const source = (path: string) =>
		`@source ${JSON.stringify(paths.relative(generatedPath, path).split(paths.sep).join("/"))};`;
	return [
		layerOrder,
		'@import "tailwindcss/theme.css" layer(theme) theme(reference);',
		'@import "tailwindcss/utilities.css" layer(utilities) source(none);',
		'@import "@ryot-io/plugin-ui-sdk/theme.css" reference;',
		...reachableSources
			.filter((path) => /\.tsx?$/.test(path))
			.map((path) => source(paths.resolve(sourcePath, path))),
		source(clientSdkRoot),
		source(uiSdkRoot),
	].join("\n");
};
