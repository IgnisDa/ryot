import { Field, TextField } from "@ryot-io/plugin-ui-sdk";

export function NameField(props: {
	readonly label: string;
	readonly value: string;
	readonly onChange: (name: string) => void;
}) {
	return (
		<Field label={props.label}>
			{(control) => (
				<TextField
					{...control}
					autoFocus
					maxLength={120}
					value={props.value}
					onChange={(event) => props.onChange(event.target.value)}
				/>
			)}
		</Field>
	);
}
