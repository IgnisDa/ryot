import {
	BrowserConfiguration,
	RecognizedPage,
} from "@ryot-io/contract/modules/browser-sources/connection";
import {
	BrowserObservation,
	BrowserObserverKind,
	BrowserPage,
	BrowserPageFact,
	BrowserUrlDetail,
} from "@ryot-io/contract/modules/browser-sources/schemas";
import { PluginLocaleCatalogs } from "@ryot-io/contract/modules/plugins/schemas";
import { ClientCompatibility } from "@ryot-io/contract/modules/system/client-compatibility";
import { IntegrationId } from "@ryot-io/contract/schema/brands";
import { Schema } from "effect";

export const Tokens = Schema.Struct({
	expiresAt: Schema.Finite,
	accessToken: Schema.String,
	refreshToken: Schema.String,
});
export type Tokens = typeof Tokens.Type;

/** The connected server. `tokens` is null once the server ended this browser's access. */
export const Connection = Schema.Struct({ origin: Schema.String, tokens: Schema.NullOr(Tokens) });
export type Connection = typeof Connection.Type;

/** What a person allowed one integration to receive from this browser. */
export const Grant = Schema.Struct({
	url: BrowserUrlDetail,
	kind: BrowserObserverKind,
	page: Schema.Array(BrowserPageFact),
});
export type Grant = typeof Grant.Type;

export const Problem = Schema.Literals(["signed-out", "unreachable"]);
export type Problem = typeof Problem.Type;

export const QueuedObservation = Schema.Struct({
	queuedAt: Schema.Finite,
	integrationId: IntegrationId,
	observation: BrowserObservation,
});
export type QueuedObservation = typeof QueuedObservation.Type;

/** A delivery that may already have reached the server, so it is only ever repeated unchanged. */
export const Batch = Schema.Struct({
	key: Schema.String,
	createdAt: Schema.Finite,
	integrationId: IntegrationId,
	observations: Schema.Array(BrowserObservation),
});
export type Batch = typeof Batch.Type;

/** A video some integration observes. `page` stays the page it started on. */
export const Playback = Schema.Struct({
	id: Schema.String,
	page: BrowserPage,
	key: Schema.String,
	tabId: Schema.Finite,
	playing: Schema.Boolean,
	startedAt: Schema.Finite,
	observedAt: Schema.Finite,
});
export type Playback = typeof Playback.Type;

/** The page that has the person's attention. */
export const Visit = Schema.Struct({
	id: Schema.String,
	page: BrowserPage,
	tabId: Schema.Finite,
	seenAt: Schema.Finite,
	startedAt: Schema.Finite,
});
export type Visit = typeof Visit.Type;

export const Recognition = Schema.Struct({ key: Schema.String, result: RecognizedPage });

export type StoredItem<A> = {
	readonly initial: A;
	readonly key: string;
	/** `session` items stay in memory and end with the browser session. */
	readonly area: "local" | "session";
	readonly schema: Schema.Codec<A, unknown>;
};

const item = <A>(
	area: StoredItem<A>["area"],
	key: string,
	schema: Schema.Codec<A, unknown>,
	initial: A,
): StoredItem<A> => ({ key, area, schema, initial });

export const items = {
	batches: item("local", "batches", Schema.Array(Batch), []),
	visit: item("session", "visit", Schema.NullOr(Visit), null),
	refreshedAt: item("local", "refreshed-at", Schema.Finite, 0),
	paused: item<boolean>("local", "paused", Schema.Boolean, false),
	problem: item("session", "problem", Schema.NullOr(Problem), null),
	queue: item("local", "queue", Schema.Array(QueuedObservation), []),
	playbacks: item("session", "playbacks", Schema.Array(Playback), []),
	connection: item("local", "connection", Schema.NullOr(Connection), null),
	grants: item("local", "grants", Schema.Record(Schema.String, Grant), {}),
	recognitions: item("session", "recognitions", Schema.Array(Recognition), []),
	configuration: item("local", "configuration", Schema.NullOr(BrowserConfiguration), null),
	compatibility: item("local", "compatibility", ClientCompatibility, { code: "compatible" }),
	catalogs: item<PluginLocaleCatalogs["catalogs"]>(
		"local",
		"catalogs",
		PluginLocaleCatalogs.fields.catalogs,
		[],
	),
} as const;
