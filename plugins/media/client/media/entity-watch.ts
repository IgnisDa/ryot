/** Watches the page's entity in the foreground and the items it lists as visible. */
export const watchEntityItems = ({
	data,
	input,
}: {
	readonly input: { readonly entityId: string };
	readonly data: undefined | { readonly items: ReadonlyArray<{ readonly id: string }> };
}) => ({ foreground: [input.entityId], visible: data?.items.map(({ id }) => id) ?? [] });
