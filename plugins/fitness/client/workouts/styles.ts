import type { MetricDeltaTone } from "@ryot-io/plugin-ui-sdk";

export const toneClasses: Readonly<Record<MetricDeltaTone, string>> = {
	info: "text-info",
	danger: "text-danger",
	success: "text-success",
	neutral: "text-text-muted",
};
