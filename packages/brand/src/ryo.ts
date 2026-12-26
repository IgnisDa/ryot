export const ryoMark = {
	highlight: "#ffffff",
	viewBox: "0 0 120 132",
	shadow: { ry: 5, cx: 60, rx: 30, cy: 125 },
	glow: { cx: 60, cy: 98, rx: 26, ry: 11, opacity: 0.16 },
	mouth: { x: 60, y: 91, width: 2.8, d: "M55 91Q60 96 65 91" },
	cheeks: { cy: 89, rx: 5.6, ry: 3.2, xs: [41, 79], opacity: 0.45 },
	eyes: { cy: 80, r: 5.4, xs: [48, 72], catchlight: { dx: -1.9, dy: -2.1, scale: 0.34 } },
	shine: { cx: 38, cy: 66, rx: 5.5, ry: 10.5, opacity: 0.5, transform: "rotate(-24 38 66)" },
	flame: "M62 8C70 28 100 46 100 76C100 99 82 114 60 114C38 114 20 99 20 76C20 50 50 36 62 8Z",
	flameStops: [
		{ offset: 0, color: "#ffd166" },
		{ offset: 0.48, color: "#ff922b" },
		{ offset: 1, color: "#f0590a" },
	],
} as const;
