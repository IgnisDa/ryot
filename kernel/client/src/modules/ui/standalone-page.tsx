import { Card } from "@ryot-io/plugin-ui-sdk";
import type { ReactNode } from "react";

import { mainContentProps } from "#/modules/navigation/skip-link";

export function AuthCard(props: { readonly labelledBy: string; readonly children: ReactNode }) {
	return (
		<section aria-labelledby={props.labelledBy} className="mx-auto w-full max-w-120">
			<Card padding="lg" className="ui-stack">
				{props.children}
			</Card>
		</section>
	);
}

export function SplitPage(props: {
	readonly titleId: string;
	readonly title: ReactNode;
	readonly intro: ReactNode;
	readonly children: ReactNode;
}) {
	return (
		<main
			{...mainContentProps}
			className="ui-page md:flex md:items-center md:justify-center md:gap-16 md:px-12 lg:gap-28"
		>
			<section aria-labelledby={props.titleId} className="mx-auto w-full max-w-120 md:mx-0">
				<h1 id={props.titleId} className="ui-heading">
					{props.title}
				</h1>
				<p className="ui-subtitle">{props.intro}</p>
			</section>
			<div className="mx-auto w-full max-w-120 md:mx-0">{props.children}</div>
		</main>
	);
}
