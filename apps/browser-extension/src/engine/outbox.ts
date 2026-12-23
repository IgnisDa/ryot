import type { BrowserIntegration } from "@ryot-io/contract/modules/browser-sources/connection";
import {
	declaredBrowserPage,
	observedBrowserPage,
} from "@ryot-io/contract/modules/browser-sources/pages";
import {
	BROWSER_SOURCE_LIMITS,
	type BrowserObservation,
	type BrowserPage,
} from "@ryot-io/contract/modules/browser-sources/schemas";
import type { IntegrationId } from "@ryot-io/contract/schema/brands";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { createUuid } from "@ryot-io/ts-utils/uuid";
import { Clock, Context, Effect, Layer, Semaphore } from "effect";

import { receivers } from "./gate";
import type { ServerError } from "./server";
import { RyotServer } from "./server";
import { type Batch, items, type Problem, type QueuedObservation } from "./state";
import { Store } from "./store";

const HOUR_MS = 60 * 60 * 1000;
const QUEUE_MAX_AGE_MS = 7 * 24 * HOUR_MS;
const QUEUE_MAX_BYTES = 4 * 1024 * 1024;
const RECOGNITION_MAX_AGE_MS = HOUR_MS;
const RECOGNITIONS_KEPT = 50;

export const recognitionKey = (integration: BrowserIntegration, page: BrowserPage) =>
	`${integration.id} ${JSON.stringify(declaredBrowserPage(page, integration))}`;

const passing = (error: ServerError): error is ServerError & { readonly reason: Problem } =>
	error.reason === "signed-out" || error.reason === "unreachable";

const queueBytes = (queue: ReadonlyArray<QueuedObservation>) =>
	utf8ByteLength(JSON.stringify(queue));

/**
 * Observations waiting to reach the server. They are saved before they are sent, so nothing is lost
 * while the server is out of reach or the browser stops the extension.
 */
export class Outbox extends Context.Service<Outbox>()("@ryot-io/browser-extension/engine/outbox", {
	make: Effect.gen(function* () {
		const store = yield* Store;
		const server = yield* RyotServer;
		const lock = Semaphore.makeUnsafe(1);

		/** Loads what the server says to observe. What was loaded last stays in use when it fails. */
		const refresh = Effect.gen(function* () {
			const connection = yield* store.read(items.connection);
			if (!connection) {
				return;
			}
			const compatibility = yield* server.compatibility(connection.origin);
			yield* store.write(items.compatibility, compatibility);
			yield* store.write(items.refreshedAt, yield* Clock.currentTimeMillis);
			if (compatibility.code !== "compatible") {
				return;
			}
			yield* store.write(items.configuration, yield* server.configuration);
			yield* store.write(items.catalogs, yield* server.catalogs);
		});

		/**
		 * Queues what one integration receives of an observation, replacing its earlier version. It is
		 * sent after `delayMs` unless a later version replaces it first.
		 */
		const enqueue = Effect.fn("Outbox.enqueue")(function* (
			integration: BrowserIntegration,
			observation: BrowserObservation,
			delayMs: number,
		) {
			const queuedAt = yield* Clock.currentTimeMillis;
			yield* store.update(items.queue, (queue) => {
				const next = [
					...queue.filter(
						(entry) =>
							entry.integrationId !== integration.id || entry.observation.id !== observation.id,
					),
					{
						queuedAt,
						sendAt: queuedAt + delayMs,
						integrationId: integration.id,
						observation: {
							...observation,
							page: declaredBrowserPage(observation.page, integration),
						},
					},
				];
				while (next.length > 1 && queueBytes(next) > QUEUE_MAX_BYTES) {
					next.shift();
				}
				return next;
			});
		});

		const allowed = Effect.gen(function* () {
			const grants = yield* store.read(items.grants);
			const configuration = yield* store.read(items.configuration);
			return (integrationId: IntegrationId, observation: BrowserObservation) =>
				receivers(configuration, grants, observation.page.url).find(
					({ id }) => id === integrationId,
				);
		});

		/** Drops what aged out and what the person or the server no longer allows. */
		const prune = Effect.gen(function* () {
			const receiver = yield* allowed;
			const now = yield* Clock.currentTimeMillis;
			const returned: QueuedObservation[] = [];
			yield* store.update(items.batches, (batches) =>
				batches.filter((batch) => {
					const kept = batch.observations.filter((entry) => receiver(batch.integrationId, entry));
					if (now - batch.createdAt > QUEUE_MAX_AGE_MS) {
						return false;
					}
					if (kept.length < batch.observations.length) {
						returned.push(
							...kept.map((observation) => ({
								observation,
								sendAt: batch.createdAt,
								queuedAt: batch.createdAt,
								integrationId: batch.integrationId,
							})),
						);
						return false;
					}
					return true;
				}),
			);
			yield* store.update(items.queue, (queue) =>
				[...returned, ...queue].filter(
					(entry) =>
						now - entry.queuedAt <= QUEUE_MAX_AGE_MS &&
						receiver(entry.integrationId, entry.observation) !== undefined,
				),
			);
		});

		const recognize = Effect.fnUntraced(function* (
			integration: BrowserIntegration,
			page: BrowserPage,
		) {
			const key = recognitionKey(integration, page);
			const known = (yield* store.read(items.recognitions)).find((entry) => entry.key === key);
			if (known) {
				return known.result;
			}
			const result = yield* server.recognize(integration.id, page);
			yield* store.update(items.recognitions, (recognitions) =>
				[...recognitions, { key, result }].slice(-RECOGNITIONS_KEPT),
			);
			return result;
		});

		const remove = (removed: ReadonlyArray<QueuedObservation>) =>
			store.update(items.queue, (queue) =>
				queue.filter(
					(entry) =>
						!removed.some(
							(other) =>
								other.integrationId === entry.integrationId &&
								other.observation.id === entry.observation.id &&
								other.observation.observedAt === entry.observation.observedAt,
						),
				),
			);

		/** Moves an integration's oldest observations into a batch, recognizing their pages first. */
		const nextBatch = Effect.fnUntraced(function* (integration: BrowserIntegration) {
			const now = yield* Clock.currentTimeMillis;
			const waiting = (yield* store.read(items.queue)).filter(
				(entry) => entry.integrationId === integration.id && entry.sendAt <= now,
			);
			const finished: QueuedObservation[] = [];
			const observations: BrowserObservation[] = [];
			for (const entry of waiting) {
				if (observations.length === BROWSER_SOURCE_LIMITS.observations) {
					break;
				}
				const { observation } = entry;
				if (!integration.recognizes || observation.subject !== undefined) {
					finished.push(entry);
					observations.push(observation);
					continue;
				}
				const recognized = yield* recognize(integration, observation.page).pipe(
					Effect.catchIf(
						(error) => error.reason === "recognition-failed",
						() => Effect.succeed("failed" as const),
					),
				);
				if (recognized === "failed") {
					if (now - entry.queuedAt > RECOGNITION_MAX_AGE_MS) {
						finished.push(entry);
					}
					continue;
				}
				finished.push(entry);
				if (recognized !== null) {
					observations.push({
						...observation,
						subject: recognized.subject,
						page: observedBrowserPage(observation.page, integration),
					});
				}
			}
			const batch: null | Batch =
				observations.length === 0
					? null
					: { observations, createdAt: now, key: createUuid(), integrationId: integration.id };
			if (batch) {
				yield* store.update(items.batches, (batches) => [...batches, batch]);
			}
			yield* remove(finished);
			return batch;
		});

		const deliver = Effect.fnUntraced(function* (integration: BrowserIntegration) {
			for (;;) {
				const batch =
					(yield* store.read(items.batches)).find(
						({ integrationId }) => integrationId === integration.id,
					) ?? (yield* nextBatch(integration));
				if (!batch) {
					return;
				}
				yield* server.deliver(integration.id, batch.key, batch.observations).pipe(
					Effect.catchIf(
						({ reason }) => reason === "rejected",
						() => Effect.void,
					),
				);
				yield* store.update(items.batches, (batches) =>
					batches.filter(({ key }) => key !== batch.key),
				);
			}
		});

		const sendAll = Effect.gen(function* () {
			const compatibility = yield* store.read(items.compatibility);
			if (compatibility.code !== "compatible") {
				return;
			}
			yield* prune;
			const configuration = yield* store.read(items.configuration);
			const refused = yield* Effect.filter(configuration?.integrations ?? [], (integration) =>
				deliver(integration).pipe(
					Effect.as(false),
					Effect.catchIf(
						(error) => !passing(error),
						() => Effect.succeed(true),
					),
				),
			);
			if (refused.length > 0) {
				yield* refresh;
				yield* prune;
			}
		});

		const reporting = <R>(effect: Effect.Effect<void, ServerError, R>) =>
			effect.pipe(
				Effect.matchEffect({
					onSuccess: () => store.write(items.problem, null),
					onFailure: (error) =>
						store.write(
							items.problem,
							error.reason === "signed-out" ? "signed-out" : "unreachable",
						),
				}),
			);

		return {
			enqueue,
			/** Sends everything due. One run at a time, so a batch is never sent twice at once. */
			flush: lock.withPermit(reporting(sendAll)),
			refresh: lock.withPermit(reporting(refresh)),
		};
	}),
}) {
	static readonly layer = Layer.effect(this, this.make);
}
