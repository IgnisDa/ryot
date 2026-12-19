import { describe, expect, it } from "bun:test";

import { type ColorToken, palette, pineSurface, type Theme } from "./palette";

type Colors = Readonly<Partial<Record<ColorToken, string>>>;

const luminance = (colors: Colors, token: ColorToken) => {
	const value = colors[token];
	if (value === undefined || !/^#[\da-f]{6}$/i.test(value)) {
		throw new Error(`Token ${token} is not a six-digit hex color: ${String(value)}`);
	}
	const channel = (offset: number) => {
		const srgb = Number.parseInt(value.slice(offset, offset + 2), 16) / 255;
		return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
};

const contrastRatio = (colors: Colors, foreground: ColorToken, background: ColorToken) => {
	const first = luminance(colors, foreground);
	const second = luminance(colors, background);
	return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
};

const readableSurfaces = ["bg", "surface", "surface-2", "raised"] as const;

const groupColors = ["blue", "teal", "purple", "orange", "crimson"] as const;

type Pairs = readonly (readonly [ColorToken, readonly ColorToken[]])[];

const textPairs: Pairs = [
	...groupColors.map(
		(color) =>
			[`group-${color}`, [...readableSurfaces, `group-${color}-soft`]] as const satisfies readonly [
				ColorToken,
				readonly ColorToken[],
			],
	),
	["info", [...readableSurfaces, "info-soft"]],
	["danger", [...readableSurfaces, "danger-soft"]],
	["accent-ink", ["accent"]],
	["warning", [...readableSurfaces, "warning-soft"]],
	["danger-ink", ["danger"]],
	["brand", ["brand-soft"]],
	["brand-text", [...readableSurfaces, "brand-soft"]],
	["text-muted", [...readableSurfaces, "accent-soft", "brand-soft"]],
	["success", [...readableSurfaces, "success-soft"]],
	["accent-text", [...readableSurfaces, "accent-soft"]],
	["text", [...readableSurfaces, "accent-soft", "brand-soft", "success-soft", "danger-soft"]],
];

const boundaryPairs: Pairs = [
	...groupColors.map(
		(color) =>
			[`group-${color}`, readableSurfaces] as const satisfies readonly [
				ColorToken,
				readonly ColorToken[],
			],
	),
	["focus", readableSurfaces],
	["translate", ["bg", "surface"]],
	["border-strong", readableSurfaces],
	["accent-border", ["accent-soft"]],
	["accent-deep", ["bg", "surface", "accent-soft"]],
];

const pineTextPairs: Pairs = [
	["text", ["bg", "surface-2", "surface-3", "nav-indicator"]],
	["text-muted", ["bg", "surface-2", "nav-indicator"]],
	["accent-text", ["bg", "surface-2"]],
	["accent-ink", ["accent"]],
];

const pineBoundaryPairs: Pairs = [
	["focus", ["bg", "surface-2", "nav-indicator"]],
	["border-strong", ["bg"]],
];

const chartRamp = [
	"chart-seq-1",
	"chart-seq-2",
	"chart-seq-3",
	"chart-seq-4",
	"chart-seq-5",
] as const satisfies readonly ColorToken[];

const themes: readonly Theme[] = ["light", "dark"];

const expectPairs = (label: string, colors: Colors, pairs: Pairs, threshold: number) => {
	for (const [foreground, backgrounds] of pairs) {
		for (const background of backgrounds) {
			const ratio = contrastRatio(colors, foreground, background);
			expect(
				ratio,
				`${label}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1, below ${threshold}:1`,
			).toBeGreaterThanOrEqual(threshold);
		}
	}
};

describe("palette contrast", () => {
	for (const theme of themes) {
		const colors = palette[theme];
		const pine = { ...colors, ...pineSurface[theme] };

		it(`steps the ${theme} chart ramp monotonically away from the surface`, () => {
			const direction = theme === "light" ? -1 : 1;
			for (const [index, token] of chartRamp.entries()) {
				const previous = chartRamp[index - 1];
				if (previous !== undefined) {
					const step = luminance(colors, token) - luminance(colors, previous);
					expect(step * direction, `${theme}: ${token}`).toBeGreaterThan(0);
				}
			}
		});

		it(`keeps ${theme} text at or above 4.5:1`, () => {
			expectPairs(theme, colors, textPairs, 4.5);
			expectPairs(`${theme} pine`, pine, pineTextPairs, 4.5);
		});

		it(`keeps ${theme} boundaries and states at or above 3:1`, () => {
			expectPairs(theme, colors, boundaryPairs, 3);
			expectPairs(`${theme} pine`, pine, pineBoundaryPairs, 3);
		});
	}
});
