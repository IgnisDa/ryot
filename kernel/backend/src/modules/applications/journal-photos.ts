import type { PhotoUpload } from "@ryot-io/contract/modules/applications/trackers";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { and, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { Effect } from "effect";

import type { DatabaseSession } from "#platform/db/session";
import { journalPhoto } from "#schema/tables/trackers";

const jpeg = (b: Buffer) =>
	b.readUIntBE(0, 3) === 0xffd8ff && b.readUInt16BE(b.length - 2) === 0xffd9;
const owned = (userId: UserId) => eq(journalPhoto.userId, userId);
export const validPhoto = (photo: typeof PhotoUpload.Type) => {
	const original = Buffer.from(photo.original, "base64");
	const thumbnail = Buffer.from(photo.thumbnail, "base64");

	if (
		original.length < 12 ||
		original.length > 5242880 ||
		thumbnail.length < 12 ||
		thumbnail.length > 262144 ||
		!jpeg(thumbnail) ||
		original.toString("base64") !== photo.original ||
		thumbnail.toString("base64") !== photo.thumbnail
	) {
		return false;
	}
	switch (photo.mime) {
		case "image/png":
			return original.toString("hex", 0, 8) === "89504e470d0a1a0a";
		case "image/jpeg":
			return jpeg(original);
		case "image/webp":
			return (
				original.toString("ascii", 0, 4) === "RIFF" && original.toString("ascii", 8, 12) === "WEBP"
			);
		default:
			return false;
	}
};
export const journalPhotos = (session: DatabaseSession["Service"]) => {
	const getPhoto = Effect.fnUntraced(function* (userId: UserId, id: string) {
		const [row] = yield* session.run((db) =>
			db
				.select()
				.from(journalPhoto)
				.where(and(owned(userId), eq(journalPhoto.id, id))),
		);
		return row;
	});
	const putPhoto = (userId: UserId, photo: typeof PhotoUpload.Type, entryId?: string) =>
		session.run((db) =>
			db
				.insert(journalPhoto)
				.values({ ...photo, userId, entryId })
				.onConflictDoNothing()
				.returning({ id: journalPhoto.id }),
		);
	const expirePhotos = (userId: UserId) =>
		session.run((db) =>
			db
				.delete(journalPhoto)
				.where(
					and(
						owned(userId),
						isNull(journalPhoto.entryId),
						sql`${journalPhoto.createdAt} < now() - interval '7 days'`,
					),
				),
		);
	const attachPhotos = Effect.fnUntraced(function* (
		userId: UserId,
		entryId: string,
		ids: readonly string[],
	) {
		const attached = eq(journalPhoto.entryId, entryId);
		if (ids.length) {
			const rows = yield* session.run((db) =>
				db
					.update(journalPhoto)
					.set({ entryId })
					.where(
						and(
							owned(userId),
							or(isNull(journalPhoto.entryId), attached),
							inArray(journalPhoto.id, [...ids]),
						),
					)
					.returning({ id: journalPhoto.id }),
			);
			if (rows.length !== ids.length) {
				return false;
			}
		}
		yield* session.run((db) =>
			db
				.delete(journalPhoto)
				.where(
					and(
						owned(userId),
						attached,
						ids.length ? notInArray(journalPhoto.id, [...ids]) : undefined,
					),
				),
		);
		return true;
	});
	return { getPhoto, putPhoto, attachPhotos, expirePhotos };
};
