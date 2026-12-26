export const watchEntityItems = ({
	data,
	input,
}: {
	readonly input: { readonly entityId: string };
	readonly data: undefined | { readonly items: ReadonlyArray<{ readonly id: string }> };
}) => ({ foreground: [input.entityId], visible: data?.items.map(({ id }) => id) ?? [] });
