import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";

import { useMediaMessages } from "../messages";

export function MediaLibraryTitle(props: {
	readonly name: string;
	readonly className?: string;
	readonly isInMediaLibrary: boolean;
}) {
	const text = useMediaMessages();
	return (
		<span className={clsx(props.className, "text-text")}>
			{props.isInMediaLibrary && (
				<span
					role="img"
					className="mr-1 text-text-subtle"
					title={text("library.in-library")}
					aria-label={text("library.in-library")}
				>
					<AppIcon size="xs" name="circle-check" className="inline-block align-baseline" />
				</span>
			)}
			{props.name}
		</span>
	);
}
