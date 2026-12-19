import { HomeSection, useHomeSections, useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { useT } from "@ryot-io/plugin-client-sdk/react";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";

export default function HomeSectionsPage() {
	const t = useT();
	const sections = useHomeSections();
	const { compact } = useRyotViewport();
	return (
		<div className={clsx("grid min-w-0", compact ? "gap-6" : "gap-8")}>
			{sections.map((section) => (
				<section className="grid min-w-0 gap-3" key={`${section.ownerPluginId}/${section.slug}`}>
					<h2 className="flex items-center gap-2 text-heading font-semibold text-text">
						<AppIcon name={section.icon} className="text-text-muted" />
						{t(section.name)}
					</h2>
					<HomeSection registration={section} />
				</section>
			))}
		</div>
	);
}
