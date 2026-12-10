import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

const SHOWN_DIAGNOSTICS = 10;

const diagnosticLocation = (diagnostic: PluginDiagnostic) => {
	const { file, line, column } = diagnostic;
	if (file === undefined || line === undefined) {
		return file;
	}
	return column === undefined
		? kernelMessage("client.plugins.diagnostics.location-line", { file, line: String(line) })
		: kernelMessage("client.plugins.diagnostics.location-column", {
				file,
				line: String(line),
				column: String(column),
			});
};

export function PluginDiagnosticList(props: { readonly diagnostics: readonly PluginDiagnostic[] }) {
	const t = useT();
	if (props.diagnostics.length === 0) {
		return null;
	}
	const remaining = props.diagnostics.length - SHOWN_DIAGNOSTICS;
	return (
		<ul className="flex flex-col gap-2 text-label text-text-muted">
			{[...props.diagnostics.slice(0, SHOWN_DIAGNOSTICS).entries()].map(
				([position, diagnostic]) => {
					const location = diagnosticLocation(diagnostic);
					return (
						<li key={position} className="flex min-w-0 flex-col gap-0.5">
							{location === undefined ? null : (
								<span className="font-mono break-all text-text">
									{typeof location === "string" ? location : t(location)}
								</span>
							)}
							<span className="break-words whitespace-pre-wrap">{diagnostic.message}</span>
						</li>
					);
				},
			)}
			{remaining > 0 ? (
				<li>{t(kernelMessage("client.plugins.diagnostics.more", { count: remaining }))}</li>
			) : null}
		</ul>
	);
}
