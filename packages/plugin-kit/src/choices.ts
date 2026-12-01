import type { ManifestText } from "@ryot-app/contract/modules/plugins/manifest-text";

export const staticChoices = <const Value extends string>(
	values: readonly Value[],
	label?: (value: Value) => ManifestText,
) => ({
	kind: "static" as const,
	values: values.map((value) => (label === undefined ? { value } : { value, label: label(value) })),
});
