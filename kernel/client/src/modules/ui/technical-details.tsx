import type { Text } from "@ryot-io/i18n/text";
import type { ReactNode } from "react";

/** Detail for support and troubleshooting, collapsed until asked for and still found by page search. */
export function TechnicalDetails(props: { readonly label: Text; readonly children: ReactNode }) {
	return (
		<details className="text-label text-text-muted">
			<summary className="cursor-pointer py-1 font-medium">{props.label}</summary>
			<div className="grid gap-2 pt-1 break-all">{props.children}</div>
		</details>
	);
}
