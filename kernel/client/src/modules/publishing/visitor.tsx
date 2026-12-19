import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRouteContext } from "@tanstack/react-router";
import { Effect } from "effect";

import { PublishingApi } from "#/api/publishing";
import { shareOrCopy } from "#/modules/device/share";
import { usePageTitle } from "#/modules/navigation/page-title";
import { mainContentProps } from "#/modules/navigation/skip-link";
import { PageContent } from "#/modules/publishing/content";
import type { RouterContext } from "#/routes/__root";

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
		PublishingApi.pipe(
			Effect.flatMap((api) =>
				api.visit(id ? { token, page: id } : { path, embed }, id ? initial : token || undefined),
			),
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
	usePageTitle(page?.content.title ?? t(kernelMessage("client.publishing.pages")));
	return (
		<main
			{...mainContentProps}
			className="mx-auto grid w-full max-w-4xl gap-6 px-5 py-8 sm:px-10 sm:py-14"
		>
			<div className="flex items-center gap-2 text-heading font-semibold text-brand-text">
				<img alt="" src="/favicon.png" className="size-7 rounded-md" />
				{t(kernelMessage("client.ui.catalog.kernel-group"))}
			</div>
			{page ? (
				<PageContent
					key={page.grant.page}
					content={page.content}
					visitor={{
						initial: page.detail,
						next: page.content.nextCursor,
						nextSection: page.content.nextSection,
						copy: (key) => shareOrCopy({ url: `${page.base}${key}` }),
						load: (after) => runtime.runSync(PublishingApi).read({ ...page.grant, after }),
						open: (key) =>
							runtime
								.runSync(PublishingApi)
								.read({ ...page.grant, item: key })
								.pipe(Effect.map((result) => result.items[0])),
					}}
				/>
			) : (
				<p role="alert">{t(kernelMessage("error.publishing.unavailable"))}</p>
			)}
		</main>
	);
}
