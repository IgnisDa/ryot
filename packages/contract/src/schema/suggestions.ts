/** The values in order, keeping the first of those equal ignoring case. */
export const uniqueIgnoringCase = (values: Iterable<string>) => {
	const seen = new Set<string>();
	const unique: string[] = [];
	for (const value of values) {
		const key = value.toLowerCase();
		if (!seen.has(key)) {
			seen.add(key);
			unique.push(value);
		}
	}
	return unique;
};

/** The list with each value it lacks ignoring case appended, or `undefined` when it gains none. */
export const rememberValues = (current: readonly string[], values: readonly string[]) => {
	const next = uniqueIgnoringCase([...current, ...values]);
	return next.length === current.length ? undefined : next;
};

/** Suggestions from a remembered list, which may be unset or malformed, then from history. */
export const rememberedSuggestions = (remembered: unknown, ...history: (readonly string[])[]) =>
	uniqueIgnoringCase([
		...(Array.isArray(remembered)
			? remembered.filter((value): value is string => typeof value === "string")
			: []),
		...history.flat(),
	]);
