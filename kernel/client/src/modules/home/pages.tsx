import type { ApplicationDestination } from "@ryot-io/contract/modules/applications/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	Button,
	buttonClassName,
	EmptyState,
	Notice,
	RowGroup,
	Skeleton,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import clsx from "clsx";
import { useId } from "react";

import type { ArrangedDestination } from "#/modules/shell/destinations";

import { HomeLink } from "./home-link";

const ADD_TRACKER_HREF = "/navigation?section=add";

const ARRANGE_HREF = "/navigation?section=shown";

const tileClassName =
	"flex min-h-14 min-w-0 items-center gap-3 rounded-lg border px-3.5 py-3 transition-colors duration-100 motion-reduce:transition-none";

export type SuggestedPages = {
	readonly pending: boolean;
	readonly disabled: boolean;
	readonly onUse: () => void;
	readonly failure: null | Message;
};

export function HomePages(props: {
	readonly suggested: null | SuggestedPages;
	readonly pages: undefined | readonly ArrangedDestination[];
}) {
	const t = useT();
	const headingId = useId();
	let content = (
		<div role="status" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
			<span className="sr-only">{t(kernelMessage("client.home.pages.loading"))}</span>
			<Skeleton className="h-14 rounded-lg" />
			<Skeleton className="h-14 rounded-lg" />
			<Skeleton className="h-14 rounded-lg" />
		</div>
	);
	if (props.pages?.length === 0) {
		const { suggested } = props;
		content = (
			<>
				{suggested === null || suggested.failure === null ? null : (
					<Notice tone="danger">{t(suggested.failure)}</Notice>
				)}
				<RowGroup>
					<EmptyState
						icon={<AppIcon size="lg" name="layers-3" />}
						title={t(kernelMessage("client.home.pages.empty.title"))}
						description={t(kernelMessage("client.home.pages.empty.description"))}
						action={
							<div className="flex flex-wrap justify-center gap-2">
								<HomeLink href={ADD_TRACKER_HREF} className={buttonClassName("primary", "md")}>
									<AppIcon name="plus" />
									{t(kernelMessage("client.home.add-tracker"))}
								</HomeLink>
								{suggested === null ? null : (
									<Button
										variant="secondary"
										onClick={suggested.onUse}
										loading={suggested.pending}
										disabled={suggested.disabled}
									>
										{t(kernelMessage("client.home.pages.use-suggested"))}
									</Button>
								)}
							</div>
						}
					/>
				</RowGroup>
			</>
		);
	} else if (props.pages !== undefined) {
		content = (
			<ul aria-labelledby={headingId} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
				{props.pages.map((page) => (
					<li key={page.key} className="min-w-0">
						{page.destination === null ? (
							<UnavailablePage />
						) : (
							<PageTile destination={page.destination} />
						)}
					</li>
				))}
				<li className="min-w-0">
					<HomeLink
						href={ADD_TRACKER_HREF}
						className={clsx(
							tileClassName,
							"border-dashed border-border text-text-muted hover:border-border-strong hover:text-text",
						)}
					>
						<AppIcon name="plus" className="shrink-0" />
						<span className="truncate text-body font-medium">
							{t(kernelMessage("client.home.add-tracker"))}
						</span>
					</HomeLink>
				</li>
			</ul>
		);
	}
	return (
		<section className="grid gap-3" aria-labelledby={headingId}>
			<h2 id={headingId} className="text-label font-semibold text-text-muted">
				{t(kernelMessage("client.home.pages"))}
			</h2>
			{content}
		</section>
	);
}

function UnavailablePage() {
	const t = useT();
	return (
		<HomeLink
			href={ARRANGE_HREF}
			className={clsx(
				tileClassName,
				"border-transparent bg-warning-soft hover:border-border-strong",
			)}
		>
			<AppIcon name="circle-alert" className="shrink-0 text-warning" />
			<span className="line-clamp-2 text-body font-medium text-text">
				{t(kernelMessage("client.home.page.unavailable"))}
			</span>
		</HomeLink>
	);
}

function PageTile(props: { readonly destination: ApplicationDestination }) {
	const t = useT();
	return (
		<HomeLink
			href={props.destination.href}
			className={clsx(tileClassName, "border-border-card bg-surface hover:bg-hover")}
		>
			<AppIcon name={props.destination.icon} className="shrink-0 text-text-muted" />
			<span className="truncate text-body font-medium text-text">
				{formatDisplayText(t, props.destination.name)}
			</span>
		</HomeLink>
	);
}
