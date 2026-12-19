import type { ContractPayload, ContractSuccess } from "@ryot-io/contract/client";
import {
	MANAGED_ASSET_RESOLUTION_MAX_ASSETS,
	type ManagedAssetLocator,
} from "@ryot-io/contract/modules/assets/schemas";
import {
	type PageDraft,
	type PreviewContent,
	publicPath,
	type PublishedContent,
	type SharedPageSummary,
	SharingError,
} from "@ryot-io/contract/modules/publishing/schemas";
import { EntitlementRequired } from "@ryot-io/contract/schema/entitlement";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createRyotHostMutation, createRyotHostQuery } from "@ryot-io/plugin-client-sdk/react";
import { Array as Arr, Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { PublishingApi } from "#/api/publishing";
import { KernelHostServices } from "#/host-services";
import { ManagedAssetsService } from "#/modules/assets/managed-assets";
import { Uploads } from "#/modules/assets/uploads";
import { shareOrCopy } from "#/modules/device/share";
import { ExternalLinks } from "#/modules/external-links/service";

const host = { hostServices: KernelHostServices };
const api = ({ runtime }: KernelHostServices) => runtime.runSync(PublishingApi);

type Success<
	Endpoint extends "page" | "save" | "link" | "pages" | "start" | "sources" | "preview",
> = ContractSuccess<"publishing", Endpoint>;
type Payload<
	Endpoint extends
		| "save"
		| "link"
		| "start"
		| "remove"
		| "addLink"
		| "publish"
		| "audience"
		| "duplicate"
		| "resetLink"
		| "removeLink",
> = ContractPayload<"publishing", Endpoint>;

export const sharingCode = (error: unknown) =>
	error instanceof AuthenticatedApiError && error.cause instanceof SharingError
		? error.cause.code
		: null;

/** What went wrong for the owner. The text of `unavailable` is written for visitors. */
export const sharingMessage = (error: unknown): Message => {
	if (error instanceof AuthenticatedApiError) {
		if (error.cause instanceof SharingError && error.cause.code !== "unavailable") {
			return error.cause.reason;
		}
		if (error.cause instanceof EntitlementRequired) {
			return kernelMessage("error.publishing.pro");
		}
	}
	return kernelMessage("client.shared-pages.failed");
};

export const pagesQuery = createRyotHostQuery<
	void,
	{ readonly origin: string; readonly pages: Success<"pages"> },
	KernelHostServices,
	AuthenticatedApiError
>(
	({ hostServices: h }) =>
		Effect.map(api(h).pages(h.scope), (pages) => ({ pages, origin: h.scope.serverUrl })),
	host,
);

export const pageQuery = createRyotHostQuery<
	string,
	Success<"page">,
	KernelHostServices,
	AuthenticatedApiError
>(({ input, hostServices: h }) => api(h).page(h.scope, input), { ...host, cancelOnUnmount: true });

/** Reads the page again after it changed somewhere else. */
export const reloadPageMutation = createRyotHostMutation<
	string,
	Success<"page">,
	KernelHostServices,
	AuthenticatedApiError
>(({ input, hostServices: h }) => api(h).page(h.scope, input), host);

export const sourcesQuery = createRyotHostQuery<
	void,
	Success<"sources">,
	KernelHostServices,
	AuthenticatedApiError
>(({ hostServices: h }) => api(h).sources(h.scope), host);

type PreviewImage = PreviewContent["cover"];
const managed = (image: PreviewImage): readonly ManagedAssetLocator[] =>
	image === null || typeof image === "string" || image.type === "remote" ? [] : [image];
const assetKey = ({ key, type }: ManagedAssetLocator) => `${type}:${key}`;

/** Finds the address of each image in the owner's library. Visitors get copies instead. */
const withImages = (
	{ scope, runtime }: KernelHostServices,
	content: PreviewContent,
): Effect.Effect<PublishedContent> => {
	const images = [
		content.cover,
		...content.sections.flatMap(({ items }) => items.map(({ image }) => image)),
	].flatMap(managed);
	const assets = [...new Map(images.map((image) => [assetKey(image), image])).values()];
	return Effect.forEach(Arr.chunksOf(assets, MANAGED_ASSET_RESOLUTION_MAX_ASSETS), (batch) =>
		runtime.runSync(ManagedAssetsService).read(scope, batch),
	).pipe(
		Effect.orElseSucceed(() => []),
		Effect.map((batches) => {
			const urls = new Map(batches.flat().map(({ url, asset }) => [assetKey(asset), url]));
			const url = (image: PreviewImage) => {
				if (image === null || typeof image === "string") {
					return image;
				}
				return image.type === "remote" ? image.url : (urls.get(assetKey(image)) ?? null);
			};
			return {
				...content,
				cover: url(content.cover),
				sections: content.sections.map((section) => ({
					...section,
					items: section.items.map((item) => ({ ...item, image: url(item.image) })),
				})),
			};
		}),
	);
};

/** The page as visitors would see it now, with what each section could also show. */
export const previewQuery = createRyotHostQuery<
	PageDraft,
	Omit<Success<"preview">, "content"> & { readonly content: PublishedContent },
	KernelHostServices,
	AuthenticatedApiError
>(
	({ input: draft, hostServices: h }) =>
		Effect.flatMap(api(h).preview(h.scope, { draft }), (preview) =>
			Effect.map(withImages(h, preview.content), (content) => ({ ...preview, content })),
		),
	{ ...host, cancelOnUnmount: true },
);

export const startMutation = createRyotHostMutation<
	Payload<"start">,
	Success<"start">,
	KernelHostServices,
	AuthenticatedApiError
>(({ input, hostServices: h }) => api(h).start(h.scope, input), host);

/** Saving leaves the lists of pages as they are, so typing never reloads them. */
export const saveMutation = createRyotHostMutation<
	Payload<"save">,
	Success<"save">,
	KernelHostServices,
	AuthenticatedApiError
>(({ input, hostServices: h }) => api(h).save(h.scope, input), host);

type PublishProgressListener = (progress: {
	readonly done: number;
	readonly total: number;
}) => void;

export const publishMutation = createRyotHostMutation<
	Payload<"publish"> & { readonly onProgress?: PublishProgressListener },
	void,
	KernelHostServices,
	AuthenticatedApiError
>(({ client, hostServices: h, input: { onProgress, ...input } }) => {
	const step = (): Effect.Effect<void, AuthenticatedApiError> =>
		Effect.flatMap(api(h).publish(h.scope, input), (progress) => {
			if (progress.state === "published") {
				return Effect.void;
			}
			onProgress?.(progress);
			return step();
		});
	return Effect.tap(step(), () => client.mutationCompleted.refresh);
}, host);

export const linkQuery = createRyotHostQuery<
	Payload<"link">,
	Success<"link">,
	KernelHostServices,
	AuthenticatedApiError
>(({ input, hostServices: h }) => api(h).link(h.scope, input), { ...host, cancelOnUnmount: true });

const changeMutation = <Input, Data>(
	run: (
		service: ReturnType<typeof api>,
		scope: KernelHostServices["scope"],
		input: Input,
	) => Effect.Effect<Data, AuthenticatedApiError>,
) =>
	createRyotHostMutation<Input, Data, KernelHostServices, AuthenticatedApiError>(
		({ input, client, hostServices: h }) =>
			Effect.tap(run(api(h), h.scope, input), () => client.mutationCompleted.refresh),
		host,
	);

export const audienceMutation = changeMutation((service, scope, input: Payload<"audience">) =>
	service.audience(scope, input),
);
export const addLinkMutation = changeMutation((service, scope, input: Payload<"addLink">) =>
	service.addLink(scope, input),
);
export const resetLinkMutation = changeMutation((service, scope, input: Payload<"resetLink">) =>
	service.resetLink(scope, input),
);
export const removeLinkMutation = changeMutation((service, scope, input: Payload<"removeLink">) =>
	service.removeLink(scope, input),
);
export const duplicateMutation = changeMutation((service, scope, input: Payload<"duplicate">) =>
	service.duplicate(scope, input),
);
export const removePageMutation = changeMutation((service, scope, input: Payload<"remove">) =>
	service.remove(scope, input),
);
export const createPageMutation = changeMutation((service, scope, input: Payload<"save">) =>
	service.save(scope, input),
);

export const uploadPhotoMutation = createRyotHostMutation<
	File,
	ManagedAssetLocator,
	KernelHostServices,
	Error
>(
	({ input: file, hostServices: { scope, runtime } }) =>
		Effect.map(
			runtime
				.runSync(Uploads)
				.uploadPermanent(scope, {
					source: file,
					action: "permanent",
					fileName: file.name,
					contentType: file.type,
				}),
			({ asset }) => asset,
		),
	host,
);

type LinkedPage = { readonly origin: string; readonly page: SharedPageSummary };

/** A public page is opened by its address, and any other page by its first link. */
const pageUrl = (h: KernelHostServices, { page, origin }: LinkedPage) => {
	const link = page.links.find(({ label }) => label === null) ?? page.links.at(0);
	return page.audience === "public" && page.address
		? Effect.succeed(origin + publicPath(page.address))
		: Effect.map(api(h).link(h.scope, { page: page.page, link: link?.id ?? "" }), ({ url }) => url);
};

export const openPageMutation = createRyotHostMutation<LinkedPage, void, KernelHostServices, Error>(
	({ input, hostServices: h }) =>
		Effect.flatMap(pageUrl(h, input), (url) =>
			Effect.asVoid(h.runtime.runSync(ExternalLinks).open({ url })),
		),
	host,
);

export const copyPageLinkMutation = createRyotHostMutation<
	LinkedPage,
	void,
	KernelHostServices,
	Error
>(
	({ input, hostServices: h }) =>
		Effect.flatMap(pageUrl(h, input), (url) => shareOrCopy({ url, title: input.page.title })),
	host,
);
