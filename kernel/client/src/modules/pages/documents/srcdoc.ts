import type { ClientCompositionDocument } from "@ryot-io/contract/modules/pages/schemas";
import {
	CLIENT_BRIDGE_NONCE_ELEMENT_ID,
	CLIENT_COMPOSITION_DESCRIPTOR_ELEMENT_ID,
	CLIENT_COMPOSITION_METADATA_ELEMENT_ID,
	CLIENT_PAGE_ROOT_ELEMENT_ID,
} from "@ryot-io/plugin-client-contract";

import type { ServerOrigin } from "#/api/origin";

const escapeHtml = (value: string) =>
	value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
const htmlJson = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

// Code in the document reaches data and other sites only through the bridge: it loads scripts,
// styles, fonts and files only from the client artifacts. Inline scripts are allowed for the import
// map; images and video may load from anywhere.
const contentSecurityPolicy = (serverUrl: ServerOrigin) => {
	const artifacts = `${serverUrl}/api/page-bundles/`;
	return [
		"default-src 'none'",
		`script-src ${artifacts} 'unsafe-inline'`,
		`style-src ${artifacts} 'unsafe-inline'`,
		`font-src ${artifacts} data:`,
		`connect-src ${artifacts}`,
		"img-src * data: blob:",
		"media-src * data: blob:",
		"form-action 'none'",
	].join("; ");
};

// A srcdoc document inherits the host's policy container, so these meta tags are its only referrer,
// content security and DNS prefetch controls and must precede every resource it can request.
export const renderClientDocument = (
	document: ClientCompositionDocument,
	serverUrl: ServerOrigin,
	nonce: string,
) => {
	const links = [
		...document.modulepreloads.map(
			(href) => `<link rel="modulepreload" href="${escapeHtml(href)}" />`,
		),
		...document.stylesheets.map(
			(href) => `<link rel="stylesheet" href="${escapeHtml(href)}" crossorigin="anonymous" />`,
		),
		...document.preloads.map(
			({ as, href, type }) =>
				`<link rel="preload" href="${escapeHtml(href)}" as="${as}" type="${escapeHtml(type)}"${as === "image" ? "" : ' crossorigin="anonymous"'} />`,
		),
	].join("\n\t\t");
	return `<!doctype html>
<html>
	<head>
		<base href="${escapeHtml(`${serverUrl}/`)}" />
		<meta name="referrer" content="no-referrer" />
		<meta http-equiv="Content-Security-Policy" content="${escapeHtml(contentSecurityPolicy(serverUrl))}" />
		<meta http-equiv="x-dns-prefetch-control" content="off" />
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<title>${escapeHtml(document.title)}</title>
		<script type="importmap" id="ryot-client-importmap">${htmlJson(document.importMap)}</script>
		${links}
		<script type="application/json" id="${CLIENT_COMPOSITION_METADATA_ELEMENT_ID}">${htmlJson(document.metadata)}</script>
		<script type="application/json" id="${CLIENT_COMPOSITION_DESCRIPTOR_ELEMENT_ID}">${htmlJson(document.descriptor)}</script>
		<script type="application/json" id="${CLIENT_BRIDGE_NONCE_ELEMENT_ID}">${htmlJson(nonce)}</script>
	</head>
	<body>
		<div id="${CLIENT_PAGE_ROOT_ELEMENT_ID}"></div>
		<script type="module" src="${escapeHtml(document.bootstrap)}"></script>
	</body>
</html>
`;
};
