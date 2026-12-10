import type { Tone } from "./model";

export const toneClasses: Readonly<Record<Tone, string>> = {
	info: "text-info",
	danger: "text-danger",
	success: "text-success",
	neutral: "text-text-muted",
	record: "text-accent-text",
};
