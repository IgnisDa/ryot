import {
	type PageSection,
	sectionKeepsUpdated,
} from "@ryot-io/contract/modules/publishing/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { Array as Arr, Clock, Context, Effect, Layer } from "effect";

import { generateOpaqueTicket } from "#platform/http/opaque-tickets";

import { sharingError } from "./errors";
import { type ImageSize, imageSource, type PageImage, PageImages } from "./images";
import { PublishingRepository } from "./repository";
import type { ResolvedSection } from "./resolve";

const MAX_PAGE_ROWS = 10_000;
const MAX_PAGE_IMAGE_BYTES = 64 * 1024 * 1024;
const ENCODING_BATCH = 8;

const imageSize = ({ kind }: Pick<ResolvedSection, "kind">): ImageSize =>
	kind === "photo" ? "wide" : "item";

const sectionImages = (section: ResolvedSection): readonly PageImage[] =>
	section.rows.flatMap(({ image }) =>
		image === null ? [] : [{ image, size: imageSize(section) }],
	);

const rowIdentity = (section: string, part: null | string, subject: string) =>
	[section, part ?? "", subject].join("\n");

type RowKeys = Map<string, string[]>;

export const publishedRows = (
	sectionId: string,
	section: ResolvedSection,
	kept: RowKeys,
	stored: ReadonlyMap<string, string>,
) =>
	section.rows.map(({ name, part, image, values, subject, membershipId }, ordinal) => ({
		part,
		name,
		values,
		ordinal,
		subject,
		sectionId,
		memberOnly: section.memberOnly && sectionKeepsUpdated(section.source),
		membershipId: section.memberOnly && sectionKeepsUpdated(section.source) ? membershipId : null,
		key: kept.get(rowIdentity(section.source.id, part, subject))?.shift() ?? generateOpaqueTicket(),
		imageId:
			image === null
				? null
				: (stored.get(imageSource({ image, size: imageSize(section) })) ?? null),
	}));

/** Turns resolved sections into what visitors read. */
export class PageEditions extends Context.Service<PageEditions>()(
	"@ryot-io/kernel-backend/modules/publishing/edition/PageEditions",
	{
		make: Effect.gen(function* () {
			const repo = yield* PublishingRepository;
			const images = yield* PageImages;

			/**
			 * Encodes the images a page still misses and keeps them, so a page with many covers can be
			 * finished over several calls. Stops after `budget` milliseconds.
			 */
			const encode = Effect.fn("PageEditions.encode")(function* (
				owner: UserId,
				page: string,
				cover: undefined | PageImage,
				sections: readonly ResolvedSection[],
				budget = Number.POSITIVE_INFINITY,
			) {
				if (sections.reduce((total, { rows }) => total + rows.length, 0) > MAX_PAGE_ROWS) {
					return yield* sharingError("large");
				}
				const wanted = new Map(
					[...(cover ? [cover] : []), ...sections.flatMap(sectionImages)].map((image) => [
						imageSource(image),
						image,
					]),
				);
				const stored = new Map(
					(yield* repo.images(page)).map(({ bytes, source }) => [source, bytes]),
				);
				let done = [...wanted.keys()].filter((source) => stored.has(source)).length;
				let size = [...wanted.keys()].reduce((sum, source) => sum + (stored.get(source) ?? 0), 0);
				const started = yield* Clock.currentTimeMillis;
				const missing = [...wanted].filter(([source]) => !stored.has(source));
				for (const batch of Arr.chunksOf(missing, ENCODING_BATCH)) {
					if ((yield* Clock.currentTimeMillis) - started > budget) {
						break;
					}
					const encoded = yield* Effect.forEach(
						batch,
						([source, image]) =>
							Effect.map(images.encode(owner, image), (jpeg) => ({
								jpeg,
								source,
								pageId: page,
								id: generateOpaqueTicket(),
							})),
						{ concurrency: "unbounded" },
					);
					size += encoded.reduce((sum, { jpeg }) => sum + (jpeg?.length ?? 0), 0);
					if (size > MAX_PAGE_IMAGE_BYTES) {
						return yield* sharingError("large");
					}
					yield* repo.addImages(encoded);
					done += batch.length;
				}
				return { done, total: wanted.size };
			});

			/** The stored copy of each image, by its source. */
			const encoded = (page: string) =>
				Effect.map(
					repo.images(page),
					(stored) =>
						new Map(stored.flatMap(({ id, bytes, source }) => (bytes > 0 ? [[source, id]] : []))),
				);

			/** Keeps the address of every item a visitor may have kept a link to. */
			const keys = Effect.fnUntraced(function* (page: string) {
				const found: RowKeys = new Map();
				for (const { key, part, section, subject } of yield* repo.rowKeys(page)) {
					const identity = rowIdentity(section, part, subject);
					found.set(identity, [...(found.get(identity) ?? []), key]);
				}
				return found;
			});

			/** An item can leave its collection while the page is being put together. */
			const checkMemberships = Effect.fnUntraced(function* (
				written: readonly { readonly membershipId: null | string }[],
			) {
				const ids = written.flatMap(({ membershipId }) => membershipId ?? []);
				if ((yield* repo.memberships(ids)).size !== new Set(ids).size) {
					return yield* sharingError("changed");
				}
				return yield* Effect.void;
			});

			return { keys, encode, encoded, checkMemberships };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export const entryOf = (owner: UserId, source: PageSection) =>
	source.kind === "entry"
		? { userId: owner, entryId: source.entryId }
		: { userId: null, entryId: null };
