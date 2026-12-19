export const optionChange =
	<Value extends string>(
		options: readonly { readonly value: Value }[],
		onChange: (value: Value) => void,
	) =>
	(value: unknown) => {
		const option = options.find((candidate) => candidate.value === value);
		if (option !== undefined) {
			onChange(option.value);
		}
	};
