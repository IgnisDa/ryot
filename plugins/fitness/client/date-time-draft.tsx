import type { Text, useT } from "@ryot-io/plugin-client-sdk/react";
import { DateTimeField } from "@ryot-io/plugin-ui-sdk";
import { resolveDateTimeInput, toDateTimeInput } from "@ryot-io/plugin-ui-sdk/datetime";
import type { Ref } from "react";

type DateTimeDraft = {
	readonly input: string;
	readonly timeZone: string;
	readonly occurrence: string | undefined;
};

export const dateTimeDraft = (
	original: null | string | undefined,
	timeZone: string,
): DateTimeDraft => ({
	timeZone,
	occurrence: undefined,
	input: original ? toDateTimeInput(original, timeZone) : "",
});

export const resolveDateTimeDraft = (draft: DateTimeDraft, original: null | string | undefined) =>
	resolveDateTimeInput(draft.input, original, draft.occurrence, draft.timeZone);

export const dateTimeDraftValidator = (
	t: ReturnType<typeof useT>,
	original: null | string | undefined,
	optional = false,
) => ({
	triggers: ["change" as const, "blur" as const],
	run: ({ value }: { readonly value: DateTimeDraft }) => {
		const { error } = resolveDateTimeDraft(value, original);
		return error === undefined || (optional && value.input === "") ? undefined : t(error);
	},
});

export function DateTimeDraftField(props: {
	readonly label: Text;
	readonly showError: boolean;
	readonly onBlur: () => void;
	readonly value: DateTimeDraft;
	readonly inputRef?: Ref<HTMLInputElement>;
	readonly original: null | string | undefined;
	readonly onChange: (draft: DateTimeDraft) => void;
}) {
	const { value, onChange } = props;
	return (
		<div onBlur={props.onBlur}>
			<DateTimeField
				label={props.label}
				value={value.input}
				showError={props.showError}
				inputRef={props.inputRef ?? null}
				resolution={resolveDateTimeDraft(value, props.original)}
				onOccurrenceChange={(occurrence) => onChange({ ...value, occurrence })}
				onChange={(input) => onChange({ ...value, input, occurrence: undefined })}
			/>
		</div>
	);
}
