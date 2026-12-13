import type { ComponentProps } from "react";

import { Button } from "./button";

export const chooseBrowserFile = (accept: string, onChoose: (file: File | null) => void) => {
	const input = document.createElement("input");
	input.type = "file";
	input.accept = accept;
	input.style.display = "none";
	const settle = (file: File | null) => {
		input.remove();
		onChoose(file);
	};
	input.addEventListener("cancel", () => settle(null));
	input.addEventListener("change", () => settle(input.files?.item(0) ?? null));
	document.body.append(input);
	input.click();
};

export function FileButton({
	accept,
	onPick,
	...props
}: Omit<ComponentProps<typeof Button>, "type" | "onClick"> & {
	readonly accept: string;
	readonly onPick: (file: File) => void;
}) {
	return (
		<Button
			{...props}
			type="button"
			onClick={() =>
				chooseBrowserFile(accept, (file) => {
					if (file !== null) {
						onPick(file);
					}
				})
			}
		/>
	);
}
