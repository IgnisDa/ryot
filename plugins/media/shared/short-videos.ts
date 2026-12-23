import { Schema } from "@ryot-io/plugin-kit/effect";
import { CalendarDate } from "@ryot-io/plugin-kit/schema";

export const shortVideosEventSchemaSlug = "short-videos";

/** The apps offered before any has been logged. A source names its app the same way. */
export const shortVideoApps = {
	tiktok: "TikTok",
	youtube: "YouTube",
	facebook: "Facebook",
	snapchat: "Snapchat",
	instagram: "Instagram",
} as const;

const ShortVideoApp = Schema.String.check(Schema.isMaxLength(100), Schema.isPattern(/^\S(.*\S)?$/));

export const ShortVideosSetInput = Schema.Struct({
	app: ShortVideoApp,
	date: CalendarDate,
	count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000 })),
});
export type ShortVideosSetInput = typeof ShortVideosSetInput.Type;

export const ShortVideosSetOutput = Schema.Struct({ count: Schema.Int });
