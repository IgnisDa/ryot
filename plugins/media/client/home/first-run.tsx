import { PluginLink } from "@ryot-io/plugin-client-sdk/plugin";
import { buttonClassName } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";

import { useMediaMessages } from "../messages";
import { AddTitleMenu } from "./add-title";

export function FirstRun(props: { readonly compact: boolean }) {
	const text = useMediaMessages();
	return (
		<section className="flex min-h-96 flex-col items-center justify-center gap-3 px-6 text-center">
			<h2 className="text-heading font-semibold text-text">{text("home.first-run.title")}</h2>
			<p className="max-w-md text-body text-text-muted">{text("home.first-run.description")}</p>
			<div className={clsx("flex gap-3 pt-2", props.compact && "w-full flex-col")}>
				<PluginLink
					className={buttonClassName("primary", "md")}
					to={{ kind: "kernel-page", page: "import-data" }}
				>
					{text("home.first-run.import")}
				</PluginLink>
				<AddTitleMenu variant="button" />
			</div>
		</section>
	);
}
