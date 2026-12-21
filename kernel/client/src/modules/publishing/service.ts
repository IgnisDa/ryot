import type { ContractPayload } from "@ryot-io/contract/client";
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
import { Array as Arr, Effect } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { PublishingApi } from "#/api/publishing";
import {
	defineKernelMutation,
	defineKernelQuery,
	type KernelHostServices,
	type KernelOperationContext,
} from "#/host-services";
import { ManagedAssetsService } from "#/modules/assets/managed-assets";
import { Uploads } from "#/modules/assets/uploads";
import { shareOrCopy } from "#/modules/device/share";
import { ExternalLinks } from "#/modules/external-links/service";

const api = ({ runtime }: KernelHostServices) => runtime.runSync(PublishingApi);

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

export const pagesQuery = defineKernelQuery(({ hostServices: h }) =>
	Effect.map(api(h).pages(h.scope), (pages) => ({ pages, origin: h.scope.serverUrl })),
);

export const pageQuery = defineKernelQuery(
	({ input, hostServices: h }: KernelOperationContext<string>) => api(h).page(h.scope, input),
	{ cancelOnUnmount: true },
);

/** Reads the page again after it changed somewhere else. */
export const reloadPageMutation = defineKernelMutation(
	({ input, hostServices: h }: KernelOperationContext<string>) => api(h).page(h.scope, input),
);

export const sourcesQuery = defineKernelQuery(({ hostServices: h }) => api(h).sources(h.scope));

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
export const previewQuery = defineKernelQuery(
	({ input: draft, hostServices: h }: KernelOperationContext<PageDraft>) =>
		Effect.flatMap(api(h).preview(h.scope, { draft }), (preview) =>
			Effect.map(withImages(h, preview.content), (content) => ({ ...preview, content })),
		),
	{ cancelOnUnmount: true },
);

export const startMutation = defineKernelMutation(
	({ input, hostServices: h }: KernelOperationContext<Payload<"start">>) =>
		api(h).start(h.scope, input),
);

/** Saving leaves the lists of pages as they are, so typing never reloads them. */
export const saveMutation = defineKernelMutation(
	({ input, hostServices: h }: KernelOperationContext<Payload<"save">>) =>
		api(h).save(h.scope, input),
);

type PublishProgressListener = (progress: {
	readonly done: number;
	readonly total: number;
}) => void;

export const publishMutation = defineKernelMutation(
	({
		client,
		hostServices: h,
		input: { onProgress, ...input },
	}: KernelOperationContext<
		Payload<"publish"> & { readonly onProgress?: PublishProgressListener }
	>) => {
		const step = (): Effect.Effect<void, AuthenticatedApiError> =>
			Effect.flatMap(api(h).publish(h.scope, input), (progress) => {
				if (progress.state === "published") {
					return Effect.void;
				}
				onProgress?.(progress);
				return step();
			});
		return Effect.tap(step(), () => client.mutationCompleted.refresh);
	},
);

export const linkQuery = defineKernelQuery(
	({ input, hostServices: h }: KernelOperationContext<Payload<"link">>) =>
		api(h).link(h.scope, input),
	{ cancelOnUnmount: true },
);

const changeMutation = <Input, Data>(
	run: (
		service: ReturnType<typeof api>,
		scope: KernelHostServices["scope"],
		input: Input,
	) => Effect.Effect<Data, AuthenticatedApiError>,
) =>
	defineKernelMutation(({ input, client, hostServices: h }: KernelOperationContext<Input>) =>
		Effect.tap(run(api(h), h.scope, input), () => client.mutationCompleted.refresh),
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

export const uploadPhotoMutation = defineKernelMutation(
	({ input: file, hostServices: { scope, runtime } }: KernelOperationContext<File>) =>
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
);

type LinkedPage = { readonly origin: string; readonly page: SharedPageSummary };

/** A public page is opened by its address, and any other page by its first link. */
const pageUrl = (h: KernelHostServices, { page, origin }: LinkedPage) => {
	const link = page.links.find(({ label }) => label === null) ?? page.links.at(0);
	return page.audience === "public" && page.address
		? Effect.succeed(origin + publicPath(page.address))
		: Effect.map(api(h).link(h.scope, { page: page.page, link: link?.id ?? "" }), ({ url }) => url);
};

export const openPageMutation = defineKernelMutation(
	({ input, hostServices: h }: KernelOperationContext<LinkedPage>) =>
		Effect.flatMap(pageUrl(h, input), (url) =>
			Effect.asVoid(h.runtime.runSync(ExternalLinks).open({ url })),
		),
);

export const copyPageLinkMutation = defineKernelMutation(
	({ input, hostServices: h }: KernelOperationContext<LinkedPage>) =>
		Effect.flatMap(pageUrl(h, input), (url) => shareOrCopy({ url, title: input.page.title })),
);
