import { HomeSection, useHomeSections, useRyotViewport } from "@ryot-io/plugin-client-sdk/plugin";
import { useT } from "@ryot-io/plugin-client-sdk/react";
import clsx from "clsx";

export default function HomeSectionsPage() {
	const t = useT();
	const sections = useHomeSections();
	const { compact } = useRyotViewport();
	return (
		<div className={clsx("grid min-w-0", compact ? "gap-6" : "gap-8")}>
			{sections.map((section) => (
				<section className="grid min-w-0 gap-3" key={`${section.ownerPluginId}/${section.slug}`}>
					<h2 className="text-heading font-semibold text-text">{t(section.name)}</h2>
					<HomeSection registration={section} />
				</section>
			))}
		</div>
	);
}
