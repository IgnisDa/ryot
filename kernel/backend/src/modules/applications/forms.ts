import type { FormPreset, Presentation } from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerAnswers, TrackerField } from "@ryot-io/contract/modules/applications/trackers";

import { validAnswers } from "./tracker-values";

export const initialPresentation: Presentation = { forms: [], layout: null };

export const validPresets = (fields: readonly TrackerField[], presets: readonly FormPreset[]) => {
	const ids = new Set<string>();
	const names = new Set<string>();
	for (const preset of presets) {
		if (
			ids.has(preset.id) ||
			names.has(preset.name.toLowerCase()) ||
			(preset.id === "default") !== (preset.name === "") ||
			!/^[a-zA-Z0-9_-]+$/.test(preset.id)
		) {
			return false;
		}
		ids.add(preset.id);
		names.add(preset.name.toLowerCase());
		const available = new Map<string, TrackerField>();
		const seen = new Set<string>();
		for (const rule of preset.rules) {
			const field = fields.find((row) => row.id === rule.fieldId && !row.retired);
			if (
				!field ||
				seen.has(field.id) ||
				(typeof rule.initial === "object" && rule.initial !== null && "kind" in rule.initial)
			) {
				return false;
			}
			seen.add(field.id);
			if (rule.hidden) {
				continue;
			}
			if (rule.initial !== null && !validAnswers({ fields }, { [field.id]: rule.initial })) {
				return false;
			}
			if (rule.when) {
				const source = available.get(rule.when.fieldId);
				if (
					!source ||
					(source.kind !== "choice" && source.kind !== "boolean") ||
					!validAnswers({ fields }, { [source.id]: rule.when.value })
				) {
					return false;
				}
			}
			available.set(field.id, field);
		}
	}
	return true;
};

export const acceptsPreset = (
	presets: readonly FormPreset[],
	id: string | undefined,
	fields: readonly TrackerField[],
	answers: TrackerAnswers,
) => {
	if (id === undefined) {
		return true;
	}
	const preset = presets.find((row) => row.id === id);
	if (!preset) {
		return false;
	}
	const active = new Map(
		fields.filter((field) => !field.retired).map((field) => [field.id, field]),
	);
	const visible = new Set<string>();
	for (const rule of preset.rules) {
		if (!active.has(rule.fieldId)) {
			continue;
		}
		const value = answers[rule.fieldId];
		const { when } = rule;
		const source = when && active.get(when.fieldId);
		const conditional =
			source &&
			(source.kind === "choice" || source.kind === "boolean") &&
			validAnswers({ fields }, { [source.id]: when.value });
		if (
			rule.hidden ||
			(conditional && (!visible.has(source.id) || answers[source.id] !== when.value))
		) {
			if (value !== undefined) {
				return false;
			}
			continue;
		}
		visible.add(rule.fieldId);
		if (
			rule.required &&
			(value === undefined ||
				(typeof value === "string" && !value.trim()) ||
				(Array.isArray(value) && !value.length))
		) {
			return false;
		}
	}
	return true;
};

export const pathValue = (input: unknown, path: readonly string[]) => {
	let value = input;
	for (const part of path) {
		if (!value || typeof value !== "object" || !Object.hasOwn(value, part)) {
			return undefined;
		}
		value = Reflect.get(value, part);
	}
	return typeof value === "string" ? value : undefined;
};
