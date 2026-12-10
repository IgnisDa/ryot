import { useState } from "react";

export function useLatestDefined<Value>(value: Value | undefined) {
	const [latest, setLatest] = useState(value);
	if (value !== undefined && value !== latest) {
		setLatest(value);
	}
	return value ?? latest;
}
