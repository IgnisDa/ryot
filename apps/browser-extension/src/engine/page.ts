import {
	BROWSER_SOURCE_LIMITS,
	type BrowserPage,
} from "@ryot-io/contract/modules/browser-sources/schemas";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { Option, Schema } from "effect";

/** What the page observer read from a page, before it is cut down to what plugins accept. */
export const PageFacts = Schema.Struct({
	url: Schema.String,
	title: Schema.String,
	headings: Schema.Array(Schema.String),
	structuredData: Schema.Array(Schema.String),
});
export type PageFacts = typeof PageFacts.Type;

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(JsonValue));

const text = (value: string) =>
	value.replaceAll(/\s+/g, " ").trim().slice(0, BROWSER_SOURCE_LIMITS.textLength).trim();

export const isObservableUrl = (url: string | undefined): url is string =>
	url !== undefined && /^https?:\/\//.test(url) && url.length <= BROWSER_SOURCE_LIMITS.urlLength;

export const pageFromFacts = (facts: PageFacts): BrowserPage => {
	const title = text(facts.title);
	const headings = [...new Set(facts.headings.map(text))]
		.filter((heading) => heading !== "")
		.slice(0, BROWSER_SOURCE_LIMITS.headings);
	const structuredData: Array<JsonValue> = [];
	for (const block of facts.structuredData) {
		const value = decodeJson(block);
		if (
			Option.isSome(value) &&
			utf8ByteLength(JSON.stringify([...structuredData, value.value])) <=
				BROWSER_SOURCE_LIMITS.structuredDataBytes
		) {
			structuredData.push(value.value);
		}
	}
	return {
		url: facts.url,
		...(title === "" ? {} : { title }),
		...(headings.length === 0 ? {} : { headings }),
		...(structuredData.length === 0 ? {} : { structuredData }),
	};
};
