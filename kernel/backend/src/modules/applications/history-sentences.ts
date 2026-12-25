import type {
	EventHistory,
	HistoryAmount,
	HistoryParam,
} from "@ryot-io/contract/modules/plugins/manifest";
import { type Message, stampNamespace } from "@ryot-io/i18n/message";

export type HistoryFacts = {
	/** Names of what the item is part of, by `partOfKey`. */
	readonly partOf: ReadonlyMap<string, string>;
	readonly event: Readonly<Record<string, unknown>>;
	readonly entity: Readonly<Record<string, unknown>>;
};

export const partOfKey = (relationships: readonly string[]) => relationships.join(" ");

/** Every way the sentences reach what an item is part of. */
export const partOfPaths = (sentences: EventHistory["sentences"]) =>
	(sentences ?? []).flatMap(({ params }) =>
		Object.values(params).flatMap((param) => ("partOf" in param ? [param.partOf] : [])),
	);

const MINUTES_PER_HOUR = 60;

const atPath = (source: unknown, path: string) => {
	let value = source;
	for (const key of path.split(".")) {
		value =
			typeof value === "object" && value !== null && Object.hasOwn(value, key)
				? Reflect.get(value, key)
				: undefined;
	}
	return value;
};

const amountValue = (amount: HistoryAmount, value: number) => {
	if (amount === "percent") {
		return value / 100;
	}
	const minutes = Math.round(amount.endsWith("-of-seconds") ? value / 60 : value);
	if (minutes < 1) {
		return undefined;
	}
	return amount.startsWith("hours-")
		? Math.floor(minutes / MINUTES_PER_HOUR)
		: minutes % MINUTES_PER_HOUR;
};

const paramValue = (param: HistoryParam, facts: HistoryFacts) => {
	if ("text" in param) {
		return param.text;
	}
	if ("partOf" in param) {
		return facts.partOf.get(partOfKey(param.partOf));
	}
	const value =
		"event" in param ? atPath(facts.event, param.event) : atPath(facts.entity, param.entity);
	if (typeof value === "string") {
		return value === "" ? undefined : value;
	}
	if (typeof value !== "number" || !Number.isFinite(value)) {
		return undefined;
	}
	return param.amount === undefined ? value : amountValue(param.amount, value);
};

/** The first declared sentence whose every argument the record fills, or none. */
export const historySentence = (
	owner: string,
	sentences: EventHistory["sentences"],
	facts: HistoryFacts,
): Message | undefined => {
	for (const { text, params } of sentences ?? []) {
		const filled: Record<string, number | string> = {};
		for (const [name, param] of Object.entries(params)) {
			const value = paramValue(param, facts);
			if (value !== undefined) {
				filled[name] = value;
			}
		}
		if (Object.keys(filled).length === Object.keys(params).length) {
			return stampNamespace(owner, { key: text.key, params: filled });
		}
	}
	return undefined;
};
