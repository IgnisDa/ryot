import type { Formatters } from "@ryot-io/i18n/formatters";
import type { TextDirection } from "@ryot-io/i18n/locale";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

export type PublicationRow = {
	readonly key: string;
	readonly label: string;
	readonly count: string;
	readonly share: number;
	readonly measure: null | string;
};

export type Publication = {
	readonly title: string;
	readonly locale: string;
	readonly summary: string;
	readonly direction: TextDirection;
	readonly rows: readonly PublicationRow[];
};

export const measureText = (
	t: (message: Message) => Text,
	formatters: Formatters,
	unit: string,
	value: number,
) =>
	unit === ""
		? formatters.number().format(value)
		: t(kernelMessage("client.questions.measure", { unit, value }));

const escapeHtml = (text: string) =>
	text.replaceAll(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const STYLE = `
:root{color-scheme:light dark;--bg:#f5f5f5;--surface:#fff;--text:#171717;--muted:#5c5c5c;--border:#e5e5e5;--track:#efefef;--accent:#fd7e14}
@media (prefers-color-scheme:dark){:root{--bg:#0e0e0e;--surface:#171717;--text:#ededed;--muted:#a3a3a3;--border:#262626;--track:#222;--accent:#fd8a2e}}
*{box-sizing:border-box;margin:0;padding:0}
body{background:var(--bg);color:var(--text);font:16px/1.5 Geist,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-text-size-adjust:100%}
main{max-width:40rem;margin:0 auto;padding:3rem 1rem 4rem}
h1{font-size:2rem;line-height:1.15;font-weight:650;letter-spacing:-.02em;overflow-wrap:anywhere}
.summary{margin-top:.5rem;color:var(--muted);font-variant-numeric:tabular-nums}
ol{list-style:none;margin-top:2rem;background:var(--surface);border:1px solid var(--border);border-radius:.75rem;overflow:hidden}
li{padding:.75rem 1rem;display:grid;gap:.5rem}
li+li{border-top:1px solid var(--border)}
.line{display:flex;align-items:baseline;justify-content:space-between;gap:1rem}
.label{min-width:0;overflow-wrap:anywhere}
.figures{display:flex;flex-shrink:0;align-items:baseline;gap:.75rem;font-variant-numeric:tabular-nums}
.measure{font-weight:600}
.count{color:var(--muted);font-size:.875rem}
.bar{height:.25rem;border-radius:999px;background:var(--track);overflow:hidden}
.bar span{display:block;height:100%;border-radius:inherit;background:var(--accent)}
@media print{body{background:#fff}ol{border-color:#ccc}}
`
	.trim()
	.replaceAll("\n", "");

const rowHtml = (row: PublicationRow) =>
	[
		'<li><div class="line">',
		`<span class="label">${escapeHtml(row.label)}</span><span class="figures">`,
		row.measure === null ? "" : `<span class="measure">${escapeHtml(row.measure)}</span>`,
		`<span class="count">${escapeHtml(row.count)}</span></span></div>`,
		`<div class="bar" aria-hidden="true"><span style="width:${row.share}%"></span></div></li>`,
	].join("");

export const publicationHtml = (publication: Publication) =>
	[
		"<!doctype html>",
		`<html lang="${escapeHtml(publication.locale)}" dir="${publication.direction}"><head>`,
		'<meta charset="utf-8">',
		`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`,
		'<meta name="referrer" content="no-referrer">',
		'<meta name="viewport" content="width=device-width, initial-scale=1">',
		`<title>${escapeHtml(publication.title)}</title>`,
		`<style>${STYLE}</style>`,
		"</head><body><main>",
		`<h1>${escapeHtml(publication.title)}</h1>`,
		`<p class="summary">${escapeHtml(publication.summary)}</p>`,
		`<ol>${publication.rows.map(rowHtml).join("")}</ol>`,
		"</main></body></html>",
	].join("");
