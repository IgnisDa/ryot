import type {
	PageAccent,
	PublishedContent,
	PublishedItem,
	PublishedSection,
} from "@ryot-io/contract/modules/publishing/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Dialog, groupColorVariable } from "@ryot-io/plugin-ui-sdk";
import type { ReactNode } from "react";

import { Artwork, type PageActions, SectionContent } from "./sections";
import { ItemDetails, ownText } from "./values";

/** Recolors a page from the theme's readable colors, in light and dark. */
export const accentStyle = (accent: PageAccent) => {
	if (accent === "default") {
		return { "--chart-accent": "var(--brand-text)" };
	}
	const color = groupColorVariable(accent);
	const soft = groupColorVariable(accent, { soft: true });
	return {
		"--focus": color,
		accentColor: color,
		"--brand-soft": soft,
		"--brand-text": color,
		"--chart-accent": color,
	};
};

export function PageCover({ url }: { readonly url: string }) {
	return (
		<img alt="" src={url} className="aspect-5/2 w-full rounded-xl object-cover @3xl:aspect-3/1" />
	);
}

export function Byline({ name }: { readonly name: string }) {
	const t = useT();
	return (
		<p className="text-text-muted">{t(kernelMessage("client.shared-page.byline", { name }))}</p>
	);
}

function PageHeader({ content }: { readonly content: PublishedContent }) {
	return (
		<header className="grid min-w-0 gap-6">
			{content.cover === null ? null : <PageCover url={content.cover} />}
			<div className="grid min-w-0 gap-2">
				<h1 className="text-title font-bold text-balance break-words text-brand-text @2xl:text-display">
					{content.title}
				</h1>
				{content.byline === null ? null : <Byline name={content.byline} />}
				{content.introduction ? (
					<p className="mt-2 max-w-prose text-heading leading-relaxed font-normal whitespace-pre-wrap break-words">
						{content.introduction}
					</p>
				) : null}
			</div>
		</header>
	);
}

/** A section without anything in it is left out of the page. */
const hasContent = ({ kind, items }: PublishedSection) =>
	kind === "text" || kind === "link" || items.length > 0;

export function PageContent({
	actions,
	content,
	compact,
}: {
	readonly compact: boolean;
	readonly actions?: PageActions;
	readonly content: PublishedContent;
}) {
	return (
		<div style={accentStyle(content.accent)} className="@container grid min-w-0 gap-12">
			<PageHeader content={content} />
			{content.sections.filter(hasContent).map((section) => (
				<section key={section.id} className="min-w-0" aria-label={section.heading ?? content.title}>
					<SectionContent
						section={section}
						compact={compact}
						actions={actions}
						title={content.title}
					/>
				</section>
			))}
		</div>
	);
}

export function ItemDialog({
	item,
	footer,
	onClose,
	section,
}: {
	readonly footer?: ReactNode;
	readonly item: PublishedItem;
	readonly onClose: () => void;
	readonly section: undefined | PublishedSection;
}) {
	const t = useT();
	return (
		<Dialog
			footer={footer}
			onClose={onClose}
			title={ownText(item.name)}
			closeLabel={t(kernelMessage("common.action.close"))}
		>
			<div className="@container grid min-w-0 gap-5">
				{item.image === null ? null : (
					<Artwork item={item} className="mx-auto w-48 max-w-full rounded-lg" />
				)}
				<ItemDetails item={item} columns={section?.columns ?? []} />
			</div>
		</Dialog>
	);
}
