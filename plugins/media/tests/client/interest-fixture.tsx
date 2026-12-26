import { expect, it } from "bun:test";

import type { EntityWatch, RyotClientAdapter } from "@ryot-io/plugin-client-sdk";
import { type RyotQuery, useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { waitFor } from "@testing-library/dom";
import { act } from "react";

import { classifyRyotQueryResult } from "../../client/media/query-state";
import { flushRyotClient, mountRyotClient } from "./test-support";

const recordingAdapter = () => {
	const interests: EntityWatch[] = [];
	const requests: Array<{ resolve: (data: unknown) => void }> = [];
	const adapter: Partial<RyotClientAdapter> = {
		query: () =>
			Effect.callback<unknown>((resume) => {
				requests.push({ resolve: (data) => resume(Effect.succeed(data)) });
			}),
		watchEntities: (interest) => {
			interests.push(interest);
			return { dispose: () => undefined, update: (next) => interests.push(next) };
		},
	};
	return { adapter, requests, interests };
};

const Probe = <Data,>({
	query,
	entityId,
}: {
	readonly entityId: string;
	readonly query: RyotQuery<{ readonly entityId: string }, Data>;
}) => <p>{classifyRyotQueryResult(useRyotQuery(query, { entityId })).status}</p>;

export const declaresEntityWatch =
	(entityId: string) =>
	<Data,>(
		name: string,
		query: RyotQuery<{ readonly entityId: string }, Data>,
		response: unknown,
		visible: readonly string[],
	) => {
		it(`${name} watches every entity it renders`, () => {
			const recording = recordingAdapter();
			const view = mountRyotClient(recording.adapter, <Probe query={query} entityId={entityId} />);
			return Effect.runPromise(
				Effect.gen(function* () {
					yield* Effect.promise(() => flushRyotClient());
					yield* Effect.promise(() =>
						act(() => {
							recording.requests[0]?.resolve(response);
							return Promise.resolve();
						}),
					);
					yield* Effect.promise(() =>
						waitFor(() => expect(view.container.textContent).toContain("ready")),
					);
					expect(recording.interests.at(-1)).toEqual<unknown>({
						assets: [],
						foreground: [entityId],
						visible: [...visible].sort(),
					});
					view.unmount();
				}),
			);
		});
	};
