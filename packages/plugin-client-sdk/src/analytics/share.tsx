import { IconButton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import type { RyotShareRequest } from "../client/adapter";
import { useShareAction } from "../queries/host-screen";

type Numbers = Extract<RyotShareRequest["target"], { readonly kind: "numbers" }>;

type SharedNumbers = {
	readonly query: Numbers["query"];
	readonly offered: Readonly<
		Record<string, { readonly choices: readonly { readonly value: string }[] }>
	>;
};

/** Shares the numbers a chart shows, or nothing when pages do not offer what it is set to. */
export function ShareNumbersButton({
	numbers,
	selection,
}: {
	readonly numbers: SharedNumbers;
	readonly selection: Readonly<Record<string, string>>;
}) {
	const { label, onSelect } = useShareAction({
		kind: "numbers",
		arguments: selection,
		query: numbers.query,
	});
	return Object.entries(numbers.offered).every(([key, { choices }]) =>
		choices.some(({ value }) => value === selection[key]),
	) ? (
		<IconButton size="sm" label={label} onClick={onSelect}>
			<AppIcon size="sm" name="share" />
		</IconButton>
	) : null;
}
