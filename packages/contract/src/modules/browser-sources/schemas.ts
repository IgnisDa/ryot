import { LocalMessage } from "@ryot-io/i18n/message";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { Schema } from "effect";

import { JsonValue } from "../../schema/json";
import { HttpUrl, IsoUtcString, strictStruct } from "../../schema/utils";

/** The largest delivery, escaped and encrypted for storage, stays recoverable as one ingestion capture. */
export const BROWSER_SOURCE_LIMITS = {
	headings: 10,
	textLength: 500,
	urlLength: 4_096,
	labelLength: 200,
	observations: 20,
	excludedSites: 500,
	minimumSeconds: 3_600,
	subjectBytes: 8 * 1024,
	structuredDataBytes: 32 * 1024,
} as const;

const jsonWithin = (maximumBytes: number) =>
	Schema.makeFilter(
		(value: unknown) =>
			utf8ByteLength(JSON.stringify(value)) <= maximumBytes ||
			`Expected at most ${maximumBytes} bytes of JSON`,
	);

const PageText = Schema.NonEmptyString.check(Schema.isMaxLength(BROWSER_SOURCE_LIMITS.textLength));

const Seconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

/** Plugin-owned JSON that recognizing a page returned. Only the plugin reads it. */
const BrowserSubject = JsonValue.check(jsonWithin(BROWSER_SOURCE_LIMITS.subjectBytes));

export const BrowserObserverKind = Schema.Literals(["playback", "activity"]);

/**
 * What a browser watches for a plugin. `playback` reports videos lasting at least `minimumSeconds`;
 * `activity` reports visits with at least `minimumSeconds` of active time.
 */
const BrowserObserver = strictStruct({
	kind: BrowserObserverKind,
	minimumSeconds: Schema.Int.check(
		Schema.isBetween({ minimum: 0, maximum: BROWSER_SOURCE_LIMITS.minimumSeconds }),
	),
});

/**
 * How much of a page's address a plugin receives: only the site, the address without its query, or
 * the address with its query, from least to most. Credentials and fragments are never included.
 */
export const BrowserUrlDetail = Schema.Literals(["host", "path", "full"]);
export type BrowserUrlDetail = typeof BrowserUrlDetail.Type;

export const BrowserPageFact = Schema.Literals(["title", "headings", "structured-data"]);
export type BrowserPageFact = typeof BrowserPageFact.Type;

/** What an integration provider receives from the browsers a person connects. */
export const browserSourceFields = {
	url: BrowserUrlDetail,
	observe: BrowserObserver,
	page: Schema.Array(BrowserPageFact).check(Schema.isUnique()),
};

/** What a person allows an integration provider to learn. A shorter minimum time asks for no more. */
export const BrowserAccess = Schema.Struct({
	url: BrowserUrlDetail,
	observes: BrowserObserverKind,
	page: Schema.Array(BrowserPageFact),
});
export type BrowserAccess = typeof BrowserAccess.Type;

export const isWithinBrowserAccess = (requested: BrowserAccess, allowed: BrowserAccess) =>
	requested.observes === allowed.observes &&
	requested.page.every((fact) => allowed.page.includes(fact)) &&
	BrowserUrlDetail.literals.indexOf(requested.url) <=
		BrowserUrlDetail.literals.indexOf(allowed.url);

/** A page as a plugin sees it: only the declared address detail and page facts. */
export const BrowserPage = strictStruct({
	title: Schema.optional(PageText),
	url: HttpUrl.check(Schema.isMaxLength(BROWSER_SOURCE_LIMITS.urlLength)),
	headings: Schema.optional(
		Schema.Array(PageText).check(Schema.isMaxLength(BROWSER_SOURCE_LIMITS.headings)),
	),
	structuredData: Schema.optional(
		Schema.Array(JsonValue).check(jsonWithin(BROWSER_SOURCE_LIMITS.structuredDataBytes)),
	),
});

export type BrowserPage = typeof BrowserPage.Type;

const intervalFields = {
	page: BrowserPage,
	startedAt: IsoUtcString,
	observedAt: IsoUtcString,
	id: Schema.String.check(Schema.isUUID()),
	subject: Schema.optional(BrowserSubject),
};

/**
 * One stretch of time on a page. Its `id` stays the same while it lasts, so a later observation
 * replaces an earlier one. A visit is reported once, after it ends.
 */
export const BrowserObservation = Schema.Union([
	strictStruct({
		...intervalFields,
		positionSeconds: Seconds,
		kind: Schema.Literal("playback"),
		durationSeconds: Schema.NullOr(Seconds),
		state: Schema.Literals(["playing", "paused", "ended"]),
	}),
	strictStruct({ ...intervalFields, activeSeconds: Seconds, kind: Schema.Literal("activity") }),
]).check(
	Schema.makeFilter(
		({ startedAt, observedAt }) =>
			Date.parse(startedAt) <= Date.parse(observedAt) ||
			"Expected an observation at or after its start",
	),
);
export type BrowserObservation = typeof BrowserObservation.Type;

export const BrowserDelivery = strictStruct({
	observations: Schema.Array(BrowserObservation).check(
		Schema.isMinLength(1),
		Schema.isMaxLength(BROWSER_SOURCE_LIMITS.observations),
	),
});
export type BrowserDelivery = typeof BrowserDelivery.Type;

export const BrowserRecognitionInput = strictStruct({ page: BrowserPage });

/** What a plugin recognized on a page: the label a person sees and the subject deliveries carry. */
export const BrowserRecognition = Schema.NullOr(
	strictStruct({
		subject: BrowserSubject,
		label: Schema.Union([
			LocalMessage,
			Schema.NonEmptyString.check(Schema.isMaxLength(BROWSER_SOURCE_LIMITS.labelLength)),
		]),
	}),
);
