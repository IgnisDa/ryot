import type { Text } from "@ryot-io/i18n/text";
import type { ComponentProps, KeyboardEvent } from "react";

const submitOnEnterInputTypes = new Set([
	"tel",
	"url",
	"date",
	"text",
	"time",
	"email",
	"number",
	"search",
	"password",
	"datetime-local",
]);

type ActionFormProps = Omit<ComponentProps<"div">, "role" | "onSubmit" | "aria-label"> & {
	readonly label: Text;
	readonly onSubmit: () => void;
};

const isSubmitOnEnterInput = (target: null | EventTarget): target is HTMLInputElement =>
	target instanceof HTMLInputElement && submitOnEnterInputTypes.has(target.type);

/** Enter submits from a one-line field, and with Command or Control from anywhere in the form. */
export function ActionForm({ label, onSubmit, onKeyDown, ...props }: ActionFormProps) {
	const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		onKeyDown?.(event);
		if (
			event.defaultPrevented ||
			event.key !== "Enter" ||
			event.repeat ||
			event.nativeEvent.isComposing ||
			!(event.metaKey || event.ctrlKey || isSubmitOnEnterInput(event.target))
		) {
			return;
		}
		event.preventDefault();
		onSubmit();
	};
	return <div {...props} role="form" aria-label={label} onKeyDown={handleKeyDown} />;
}
