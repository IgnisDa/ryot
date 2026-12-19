import { palette, type Theme } from "@ryot-io/brand";
import type { PublicationPlot } from "@ryot-io/contract/modules/publishing/schemas";
import { useFormatters } from "@ryot-io/i18n/react";
import { useState } from "react";

type Point = {
	readonly tick: string;
	readonly label: string;
	readonly value: number;
	readonly position: number;
};
const colors = (mode: Theme) => {
	const tokens = palette[mode];
	return `:root { color-scheme:${mode}; background:${tokens.bg}; --ink:${tokens["brand-text"]}; --muted:${tokens["text-muted"]}; --accent:${tokens["chart-accent"]}; }`;
};
const draw = (plot: PublicationPlot, points: readonly Point[], number: Intl.NumberFormat) => {
	const doc = document.implementation.createHTMLDocument();
	const policy = doc.createElement("meta");
	policy.httpEquiv = "Content-Security-Policy";
	policy.content =
		"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
	doc.head.prepend(policy);
	const style = doc.createElement("style");
	style.textContent = `
 ${colors("light")}
 @media(prefers-color-scheme:dark){${colors("dark")}}
 body { margin: 0; font: 1rem system-ui; color:var(--ink); }
 main { position:absolute; inset:2.5rem 0 2rem;  }
 svg {width:100%;height:100%;overflow:visible}
 button { border:none; background:none; position:absolute; top:0; bottom:0; padding:0; color:inherit; cursor:crosshair }
 button:hover,button:focus-visible { background:color-mix(in srgb,currentColor 10%,transparent) }
 button strong {display:none;position:fixed;inset:.3rem 0 auto;font:600 1rem system-ui;justify-content:space-between;gap:1em}
 button:hover strong,button:focus strong,main:not(:has(button:is(:focus,:hover))) button[data-highlight] strong {display:flex}
 main:has(button:hover) button:focus:not(:hover) strong {display:none}
 small {position:absolute;top:calc(100% + .5rem);left:0;width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font: .8rem system-ui;color:var(--muted)}
 span {white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
 b {font-variant-numeric:tabular-nums}
 `;
	doc.head.append(style);
	const root = doc.createElement("main");
	doc.body.append(root);
	const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
	root.append(svg);
	const values = points.map((point) => point.value);
	const min = Math.min(0, ...values);
	const peak = Math.max(...values);
	const range = Math.max(0, peak) - min || 1;
	const y = (value: number) => 100 - 100 * ((value - min) / range);
	const slots = (points.at(-1)?.position ?? 0) + 1;
	const width = 100 / slots;
	const highlight = plot.emphasis === "peak" ? values.indexOf(peak) : points.length - 1;
	const mark = (
		parent: Element,
		kind: "rect" | "circle" | "polygon" | "polyline",
		attrs: Record<string, string>,
	) => {
		const shape = doc.createElementNS(svg.namespaceURI, kind);
		for (const [key, value] of Object.entries(attrs)) {
			shape.setAttribute(key, value);
		}
		parent.append(shape);
	};
	for (const layer of plot.marks) {
		if (layer === "line" || layer === "area") {
			const track = doc.createElementNS(svg.namespaceURI, "svg");
			track.setAttribute("viewBox", "0 0 100 100");
			track.setAttribute("preserveAspectRatio", "none");
			const coords = points
				.map(({ value, position }) => `${width * (position + 0.5)},${y(value)}`)
				.join(" ");
			if (layer === "line") {
				mark(track, "polyline", {
					fill: "none",
					points: coords,
					"stroke-width": "2",
					stroke: "currentColor",
					"vector-effect": "non-scaling-stroke",
				});
			} else {
				mark(track, "polygon", {
					opacity: ".16",
					fill: "currentColor",
					points: `${width / 2},${y(0)} ${coords} ${100 - width / 2},${y(0)}`,
				});
			}
			svg.append(track);
			continue;
		}
		points.forEach(({ value, position }, index) => {
			const fill = index === highlight ? "var(--accent)" : "currentColor";
			if (layer === "bars") {
				mark(svg, "rect", {
					fill,
					rx: ".25rem",
					width: `${width * 0.64}%`,
					y: `${Math.min(y(value), y(0))}%`,
					x: `${width * (position + 0.18)}%`,
					height: `${Math.abs(y(0) - y(value))}%`,
				});
			} else {
				mark(svg, "circle", {
					fill,
					r: ".32rem",
					cy: `${y(value)}%`,
					cx: `${width * (position + 0.5)}%`,
				});
			}
		});
	}
	const stride = Math.ceil(slots / 4);
	let nextLabel = 0;
	points.forEach(({ tick, label, value, position }, index) => {
		const button = doc.createElement("button");
		button.style.left = `${width * position}%`;
		button.style.width = `${width}%`;
		if (index === highlight) {
			button.dataset.highlight = "";
		}
		const tooltip = doc.createElement("strong");
		const name = doc.createElement("span");
		const amount = doc.createElement("b");
		name.textContent = label;
		amount.textContent = number.format(value);
		name.id = `label-${index}`;
		amount.id = `value-${index}`;
		button.setAttribute("aria-labelledby", `${name.id} ${amount.id}`);
		tooltip.append(name, amount);
		button.append(tooltip);
		if (
			index === 0 ||
			position === slots - 1 ||
			(position >= nextLabel && position + stride * 1.5 < slots)
		) {
			nextLabel = position + stride * (index === 0 ? 1.5 : 1);
			const axis = doc.createElement("small");
			axis.textContent = tick;
			axis.style.width = `${stride * 100}%`;
			if (index === 0) {
				axis.style.textAlign = "left";
			} else if (position === slots - 1) {
				axis.style.left = "auto";
				axis.style.right = "0";
				axis.style.textAlign = "right";
			} else {
				axis.style.left = `${(1 - stride) * 50}%`;
			}
			button.append(axis);
		}
		root.append(button);
	});
	return doc.documentElement.outerHTML;
};

export function PublishedPlot({
	plot,
	title,
	points,
}: {
	readonly title: string;
	readonly plot: PublicationPlot;
	readonly points: readonly Point[];
}) {
	const format = useFormatters().number();
	const [source] = useState(() => draw(plot, points, format));
	return (
		<iframe
			sandbox=""
			title={title}
			srcDoc={source}
			referrerPolicy="no-referrer"
			className="h-48 w-full border-0"
		/>
	);
}
