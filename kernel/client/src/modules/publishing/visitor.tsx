import type { PublishedItem, PublishedSection } from "@ryot-io/contract/modules/publishing/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Button } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { useRouteContext } from "@tanstack/react-router";
import { Effect } from "effect";
import { HttpClient } from "effect/http";
import { useState } from "react";

import { openVisitorPage, readVisitorRows } from "#/api/publishing";
import { shareOrCopy } from "#/modules/device/share";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { useIsDesktop } from "#/modules/shell/breakpoint";
import type { RouterContext } from "#/routes/__root";

import { ItemDialog, PageContent } from "./page";

const RYOT_URL = "https://ryot.io";

type Opened = { readonly item: PublishedItem; readonly section: undefined | PublishedSection };

export function loadVisitor(
	context: RouterContext,
	location: { hash: string; pathname: string },
	id?: string,
) {
	const [token = "", initial] = location.hash.split(".");
	const embed = location.pathname.startsWith("/embed/");
	const path = embed ? location.pathname.slice(6) : location.pathname;
	if (location.hash) {
		window.history.replaceState(window.history.state, "", window.location.pathname);
	}
	return context.runtime.runPromise(
		openVisitorPage(
			id ? { token, page: id } : { path, embed },
			id ? initial : token || undefined,
		).pipe(
			Effect.map((result) => ({
				...result,
				base: `${window.location.origin}${path}#${id ? token + "." : ""}`,
			})),
			Effect.orElseSucceed(() => null),
		),
	);
}

export function VisitorPage({ page }: { readonly page: Awaited<ReturnType<typeof loadVisitor>> }) {
	const { runtime } = useRouteContext({ from: "__root__" });
	const t = useT();
	const compact = !useIsDesktop();
	const [copied, setCopied] = useState<null | string>(null);
	const [opened, setOpened] = useState<null | Opened>(() =>
		page?.opened
			? {
					item: page.opened.item,
					section: page.content.sections.find(({ id }) => id === page.opened?.section),
				}
			: null,
	);
	usePageTitle(page?.content.title ?? t(kernelMessage("client.shared-pages.title")));
	const copy = (key: string) => {
		if (page) {
			void Effect.runPromise(
				shareOrCopy({ url: `${page.base}${key}` }).pipe(
					Effect.match({ onSuccess: () => setCopied(key), onFailure: () => setCopied(null) }),
				),
			);
		}
	};
	return (
		<main
			{...mainContentProps}
			className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col gap-16 px-5 pt-8 pb-10 sm:px-10 sm:pt-12"
		>
			{page ? (
				<PageContent
					compact={compact}
					key={page.grant.page}
					content={page.content}
					actions={{
						open: (section, item) => setOpened({ item, section }),
						more: (section, after) =>
							readVisitorRows({ ...page.grant, after, section }).pipe(
								Effect.provideService(
									HttpClient.HttpClient,
									runtime.runSync(HttpClient.HttpClient),
								),
							),
					}}
				/>
			) : (
				<p role="alert" className="m-auto max-w-prose text-center">
					{t(kernelMessage("error.publishing.unavailable"))}
				</p>
			)}
			<footer className="mt-auto flex justify-center">
				<a
					target="_blank"
					href={RYOT_URL}
					rel="noopener noreferrer"
					className="inline-flex items-center gap-2 text-label text-text-muted hover:text-text pointer-coarse:min-h-11"
				>
					<img alt="" src="/favicon.png" className="size-5 rounded-sm" />
					{t(kernelMessage("client.shared-page.made-with"))}
				</a>
			</footer>
			{opened ? (
				<ItemDialog
					item={opened.item}
					section={opened.section}
					onClose={() => setOpened(null)}
					footer={
						<Button variant="secondary" onClick={() => copy(opened.item.key)}>
							<AppIcon name={copied === opened.item.key ? "check" : "link"} />
							{t(
								copied === opened.item.key
									? kernelMessage("client.shared-page.link-copied")
									: kernelMessage("client.shared-page.copy-link"),
							)}
						</Button>
					}
				/>
			) : null}
		</main>
	);
}
