import type { ContractSuccess } from "@ryot-io/contract/client";
import type { PublishedContent, PublishedItem } from "@ryot-io/contract/modules/publishing/schemas";
import { useT } from "@ryot-io/i18n/react";
import { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button, Dialog, LoadMoreButton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Effect } from "effect";
import { useState } from "react";

import { Library } from "./library";
import { Answers, Detail, Sequence, Story } from "./reading";
import { SeriesTable } from "./series";

const itemTitle = (name: string) => Text(name);
export function PageContent({
	remove,
	content,
	visitor,
}: {
	readonly content: PublishedContent;
	readonly remove?: (key: string) => void;
	readonly visitor?: {
		readonly next: null | string;
		readonly nextSection: number | undefined;
		readonly initial: undefined | PublishedItem;
		readonly copy: (key: string) => Effect.Effect<void, unknown>;
		readonly open: (key: string) => Effect.Effect<undefined | PublishedItem, unknown>;
		readonly load: (after: string) => Effect.Effect<ContractSuccess<"visitors", "read">, unknown>;
	};
}) {
	const t = useT();

	const [groups] = useState(() =>
		Array.from([undefined, ...(content.sections ?? [])], (section) => ({
			section,
			key: createUuid(),
		})),
	);
	const [nextSection, setNextSection] = useState(visitor?.nextSection);
	const [detail, setDetail] = useState(visitor?.initial);
	const [items, setItems] = useState(content.items);
	const [next, setNext] = useState(visitor?.next ?? null);
	const [isFetchingNextPage, setFetching] = useState(false);
	const [unavailable, setUnavailable] = useState(false);
	const [copied, setCopied] = useState(false);
	const [pending, setPending] = useState(false);
	const open = (item: PublishedItem) => {
		setCopied(false);
		if (!visitor) {
			setDetail(item);
			return;
		}
		setPending(true);
		void Effect.runPromise(
			visitor.open(item.key).pipe(
				Effect.match({
					onFailure: () => setUnavailable(true),
					onSuccess: (value) => {
						if (value) {
							setDetail(value);
						} else {
							setUnavailable(true);
						}
					},
				}),
				Effect.ensuring(Effect.sync(() => setPending(false))),
			),
		);
	};
	const more = (all: boolean) => {
		if (!next || !visitor || isFetchingNextPage) {
			return;
		}
		setFetching(true);
		const load = visitor.load;
		const read: Effect.Effect<
			Pick<ContractSuccess<"visitors", "read">, "items" | "nextCursor" | "nextSection">,
			unknown
		> = all
			? readAllPages(
					Effect.fnUntraced(function* (after) {
						const result = yield* load(after ?? next);
						return {
							items: result.items,
							pageInfo: { nextCursor: result.nextCursor, hasMore: result.nextCursor !== null },
						};
					}),
				).pipe(Effect.map((result) => ({ nextCursor: null, items: result.items })))
			: load(next);
		void Effect.runPromise(
			read.pipe(
				Effect.match({
					onFailure: () => setUnavailable(true),
					onSuccess: (result) => {
						setItems((current) => [...current, ...result.items]);
						setNext(result.nextCursor);
						setNextSection(result.nextSection);
					},
				}),
				Effect.ensuring(Effect.sync(() => setFetching(false))),
			),
		);
	};
	if (unavailable) {
		return <p role="alert">{t(kernelMessage("error.publishing.unavailable"))}</p>;
	}
	const primary = items.find((item) => !item.section && item.format === "feature");
	const actions = { open, pending };
	return (
		<div className="grid min-w-0 gap-8">
			<header className="@container grid min-w-0 gap-3">
				{primary ? (
					<Story {...actions} item={primary} title={content.title} intro={content.intro} />
				) : (
					<h1 className="text-title font-bold text-balance break-words @xl:text-display">
						{content.title}
					</h1>
				)}
				{!primary && content.intro ? (
					<p className="max-w-prose text-heading whitespace-pre-wrap break-words text-text-muted">
						{content.intro}
					</p>
				) : null}
			</header>
			{groups.map(({ key, section }, index) => {
				const rows = items.filter((item) => (item.section ?? 0) === index);
				const first = rows.at(0);
				if (index === 0 && (primary || !first)) {
					return null;
				}
				if (nextSection !== undefined && index > nextSection) {
					return null;
				}
				if (!first && nextSection === index) {
					return null;
				}
				const complete = nextSection !== index;
				const render = () => {
					if (!first) {
						return null;
					}
					if (first.format === "list" || first.format === "gallery") {
						return (
							<Library
								{...actions}
								rows={rows}
								load={more}
								complete={complete}
								layout={content.layout}
								fetching={isFetchingNextPage}
							/>
						);
					}
					if (first.format === "sequence") {
						return <Sequence {...actions} rows={rows} />;
					}
					if (first.format === "article" || first.format === "feature") {
						return <Story {...actions} item={first} />;
					}
					if (first.format === "series" || first.format === "daily") {
						return <SeriesTable rows={rows} section={section} complete={complete} />;
					}
					return <Answers {...actions} rows={rows} />;
				};
				return (
					<section
						key={key}
						className="grid min-w-0 gap-4"
						aria-label={section?.heading ?? content.title}
					>
						{section ? (
							<header className="grid min-w-0 gap-2">
								<h2 className="text-metric font-semibold break-words">{section.heading}</h2>
								{section.body ? (
									<p className="max-w-prose leading-relaxed whitespace-pre-wrap break-words">
										{section.body}
									</p>
								) : null}
							</header>
						) : null}
						{render()}
					</section>
				);
			})}
			{next &&
			!items.some(
				(item) =>
					item.section === nextSection && (item.format === "gallery" || item.format === "list"),
			) ? (
				<LoadMoreButton onClick={() => more(false)} isFetchingNextPage={isFetchingNextPage} />
			) : null}
			{detail ? (
				<Dialog
					title={itemTitle(detail.name)}
					onClose={() => setDetail(undefined)}
					closeLabel={t(kernelMessage("common.action.close"))}
					footer={
						visitor ? (
							<Button
								variant="secondary"
								onClick={() =>
									void Effect.runPromise(
										visitor
											.copy(detail.key)
											.pipe(
												Effect.match({
													onSuccess: () => setCopied(true),
													onFailure: () => setCopied(false),
												}),
											),
									)
								}
							>
								<AppIcon name={copied ? "check" : "link"} />
								{t(
									copied
										? kernelMessage("client.publishing.saved")
										: kernelMessage("client.publishing.copy"),
								)}
							</Button>
						) : null
					}
				>
					<Detail item={detail} />
					{remove ? (
						<Button variant="danger" onClick={() => remove(detail.key)}>
							{t(kernelMessage("client.publishing.remove"))}
						</Button>
					) : null}
				</Dialog>
			) : null}
		</div>
	);
}
