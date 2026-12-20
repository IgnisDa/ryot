import { afterEach, describe, expect } from "bun:test";

import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { defineOperationContract } from "@ryot-io/plugin-kit/operations";
import { nextPageCursor } from "@ryot-io/ryotql/paging";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, getByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { Context, Effect, Fiber, Schema } from "effect";
import { act, type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

import type { RyotClientAdapter } from "../client/adapter";
import { ChangesConflict, RyotClientError } from "../client/errors";
import {
	createTestDeviceStorage,
	createTestRyotClock,
	waitForMessagePortMacrotask,
} from "../testing";
import {
	createRyotHostQuery,
	createRyotMutation,
	createRyotQuery,
	type RyotHostServices,
} from "./definitions";
import { useDeviceStorage } from "./device-storage";
import {
	type RyotMutationResult,
	type RyotQueryResult,
	useRyotMutation,
	useRyotQuery,
} from "./hooks";
import { paginationItems } from "./pagination";
import { useRyotInfiniteQuery } from "./pagination-hook";
import { RyotProvider } from "./provider";
import type { RyotSubmission } from "./submission";
import { useRyotSubmission } from "./submission-hook";

const orderSchema = Schema.Struct({ order: Schema.Literals(["newest", "oldest"]) });
const ORDER_ENTRY = '["fixture","order"]';

type TestClock = ReturnType<typeof createTestRyotClock>;

function LabelView(props: { readonly writes: readonly string[] }) {
	const value = useDeviceStorage({
		key: "label",
		pluginId: PluginId.make("fixture"),
		schema: Schema.String.check(Schema.isNonEmpty()),
	});
	const { writes } = props;
	return value.status === "ready" ? (
		<button
			type="button"
			onClick={() => {
				for (const next of writes) {
					value.set(next);
				}
			}}
		>
			{`${value.value ?? "unset"}:${value.error?.reason ?? "none"}`}
		</button>
	) : (
		<p>loading</p>
	);
}
function OrderView(props: { readonly writes: ReadonlyArray<null | typeof orderSchema.Type> }) {
	const value = useDeviceStorage({
		key: "order",
		schema: orderSchema,
		pluginId: PluginId.make("fixture"),
	});
	const { writes } = props;
	return value.status === "ready" ? (
		<button
			type="button"
			onClick={() => {
				for (const next of writes) {
					if (next === null) {
						value.remove();
					} else {
						value.set(next);
					}
				}
			}}
		>
			{`${value.value?.order ?? "unset"}:${value.error?.reason ?? "none"}`}
		</button>
	) : (
		<p>loading</p>
	);
}
const createRefusingDeviceStorage = (initial: Iterable<readonly [string, JsonValue]>) => {
	const storage = createTestDeviceStorage(initial);
	const refusals: Array<(error: RyotClientError) => void> = [];
	const accessDeviceStorage: NonNullable<RyotClientAdapter["accessDeviceStorage"]> = (request) =>
		request.action === "get"
			? storage.accessDeviceStorage(request)
			: Effect.callback<never, RyotClientError>((resume) => {
					refusals.push((error) => resume(Effect.fail(error)));
				});
	const refuse = (index: number, reason: RyotClientError["reason"]) =>
		Effect.andThen(
			Effect.sync(() => refusals[index]?.(new RyotClientError({ reason }))),
			waitForMessagePortMacrotask,
		);
	return { refuse, accessDeviceStorage };
};
const clickButton = (container: HTMLElement) =>
	Effect.promise(() =>
		act(() => {
			fireEvent.click(getByRole(container, "button"));
			return Promise.resolve();
		}),
	);
const roots: Root[] = [];
const clocks: TestClock[] = [];
const makeClock = (adapter: Partial<RyotClientAdapter> = {}) => {
	const clock = createTestRyotClock(adapter);
	clocks.push(clock);
	return clock;
};
const render = (children: ReactNode, clock = makeClock(), hostServices?: RyotHostServices) => {
	const container = document.createElement("div");
	document.body.append(container);
	const root = createRoot(container);
	roots.push(root);
	act(() =>
		root.render(
			<RyotProvider runtime={clock.runtime} hostServices={hostServices}>
				{children}
			</RyotProvider>,
		),
	);
	return { root, clock, container };
};
afterEach(() => {
	for (const root of roots.splice(0)) {
		act(() => root.unmount());
	}
	return Effect.runPromise(
		Effect.andThen(
			Effect.forEach(clocks.splice(0), (clock) => Effect.promise(() => clock.dispose()), {
				discard: true,
				concurrency: "unbounded",
			}),
			Effect.sync(() => {
				document.body.innerHTML = "";
			}),
		),
	);
});

describe("Effect-native React definitions", () => {
	it.live(
		"pauses an infinite query without discarding its loaded pages or repeating its request",
		() =>
			Effect.gen(function* () {
				let requests = 0;
				const query = createRyotQuery<undefined, { readonly items: readonly string[] }>(() =>
					Effect.sync(() => {
						requests += 1;
						return { items: ["loaded"] };
					}),
				);
				const View = ({ enabled }: { readonly enabled: boolean }) => {
					const result = useRyotInfiniteQuery(query, undefined, {
						enabled,
						initialPageParam: null,
						getNextPageParam: () => null,
						getPageInput: () => undefined,
					});
					return <p>{result.data?.items.join(",") ?? "pending"}</p>;
				};
				const { root, clock, container } = render(<View enabled={false} />);
				expect(requests).toBe(0);
				for (const enabled of [true, false, true]) {
					act(() =>
						root.render(
							<RyotProvider runtime={clock.runtime}>
								<View enabled={enabled} />
							</RyotProvider>,
						),
					);
					yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("loaded")));
					expect(requests).toBe(1);
				}
			}),
		testTimeout,
	);

	it.live(
		"interrupts superseded pagination requests even when the base query normally stays cached",
		() =>
			Effect.gen(function* () {
				type Page = {
					readonly items: readonly string[];
					readonly pageInfo: { readonly nextCursor: null | string };
				};
				const requests: Array<{
					readonly selection: string;
					readonly signal: AbortSignal;
					readonly resume: (page: Page) => void;
				}> = [];
				const query = createRyotQuery<
					{ readonly selection: string; readonly after: null | string },
					Page
				>(({ input }) =>
					Effect.callback<Page>((resume, signal) => {
						requests.push({
							signal,
							selection: input.selection,
							resume: (page) => resume(Effect.succeed(page)),
						});
					}),
				);
				const View = ({ selection }: { readonly selection: string }) => {
					const result = useRyotInfiniteQuery(query, selection, {
						initialPageParam: null,
						getNextPageParam: nextPageCursor,
						getPageInput: (input, after: null | string) => ({ after, selection: input }),
					});
					return <p>{result.data?.items.join(",") ?? "pending"}</p>;
				};
				const { root, clock, container } = render(<View selection="old" />);
				expect(requests[0]?.selection).toBe("old");
				act(() => {
					root.render(
						<RyotProvider runtime={clock.runtime}>
							<View selection="new" />
						</RyotProvider>,
					);
				});
				yield* Effect.promise(() => waitFor(() => expect(requests[0]?.signal.aborted).toBe(true)));
				expect(requests[1]?.selection).toBe("new");
				act(() => requests[0]?.resume({ items: ["stale"], pageInfo: { nextCursor: null } }));
				expect(container.textContent).toBe("pending");
				act(() => requests[1]?.resume({ items: ["current"], pageInfo: { nextCursor: null } }));
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("current")));
			}),
		testTimeout,
	);
	it.live(
		"keeps pagination idle through an atomic background refresh of all loaded pages",
		() =>
			Effect.gen(function* () {
				type Page = {
					readonly items: readonly string[];
					readonly pageInfo: { readonly hasMore: boolean; readonly nextCursor: null | string };
				};
				const requests: Array<{
					readonly after: null | string;
					readonly resume: (page: Page) => void;
				}> = [];
				const query = createRyotQuery<null | string, Page>(
					({ input: after }) =>
						Effect.callback<Page>((resume) => {
							requests.push({ after, resume: (page) => resume(Effect.succeed(page)) });
						}),
					{ cancelOnUnmount: true },
				);
				const View = () => {
					const result = useRyotInfiniteQuery(query, undefined, {
						initialPageParam: null,
						getNextPageParam: nextPageCursor,
						getPageInput: (_, after: null | string) => after,
					});
					return (
						<>
							<p>
								{paginationItems(
									result.pages,
									(page) => page.items,
									(item) => item,
								).join(",")}
							</p>
							<button disabled={result.isFetching} onClick={result.fetchNextPage}>
								{result.isFetchingNextPage ? "Loading more" : "Load more"}
							</button>
							<output>{result.isRefreshing ? "refreshing" : "idle"}</output>
						</>
					);
				};
				const clock = makeClock();
				const { container } = render(<View />, clock);
				act(() =>
					requests[0]?.resume({
						items: ["first"],
						pageInfo: { hasMore: true, nextCursor: "older" },
					}),
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelector("p")?.textContent).toBe("first")),
				);
				act(() => {
					fireEvent.click(getByRole(container, "button", { name: "Load more" }));
				});
				expect(getByRole(container, "button", { name: "Loading more" })).toBeTruthy();
				expect(requests[1]?.after).toBe("older");
				act(() =>
					requests[1]?.resume({
						items: ["second"],
						pageInfo: { hasMore: true, nextCursor: "last" },
					}),
				);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelector("p")?.textContent).toBe("first,second")),
				);
				const refreshed = yield* Effect.forkChild(clock.client.mutationCompleted.refresh);
				yield* Effect.promise(() => waitFor(() => expect(requests).toHaveLength(3)));
				expect(getByRole(container, "button", { name: "Load more" })).toBeTruthy();
				expect(container.querySelector("output")?.textContent).toBe("refreshing");
				act(() =>
					requests[2]?.resume({
						items: ["first updated"],
						pageInfo: { hasMore: true, nextCursor: "fresh" },
					}),
				);
				yield* Effect.promise(() => waitFor(() => expect(requests).toHaveLength(4)));
				expect(requests[3]?.after).toBe("fresh");
				expect(container.querySelector("p")?.textContent).toBe("first,second");
				expect(getByRole(container, "button", { name: "Load more" })).toBeTruthy();
				act(() =>
					requests[3]?.resume({
						items: ["second updated"],
						pageInfo: { hasMore: false, nextCursor: null },
					}),
				);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(container.querySelector("p")?.textContent).toBe("first updated,second updated"),
					),
				);
				expect(container.querySelector("output")?.textContent).toBe("idle");
				yield* Fiber.join(refreshed);
			}),
		testTimeout,
	);
	it.live(
		"retains a submission through an unknown transport outcome before accepting a new one",
		() =>
			Effect.gen(function* () {
				const attempts: RyotSubmission<{ value: number }>[] = [];
				let identity = 0;
				const mutation = createRyotMutation<RyotSubmission<{ value: number }>, null>(({ input }) =>
					Effect.suspend(() => {
						attempts.push(input);
						return attempts.length === 1
							? Effect.fail(new RyotClientError({ reason: "transport" }))
							: Effect.succeed(null);
					}),
				);
				const View = () => {
					const submission = useRyotSubmission(mutation, {
						createId: () => `submission-${++identity}`,
					});
					return (
						<>
							<p>{submission.status}</p>
							<button
								onClick={() => {
									submission.submit({ value: 0 });
									submission.submit({ value: 1 });
								}}
							>
								Submit
							</button>
							<button onClick={submission.retry}>Retry</button>
						</>
					);
				};
				const { container } = render(<View />);
				fireEvent.click(getByRole(container, "button", { name: "Submit" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelector("p")?.textContent).toBe("retained")),
				);
				expect(attempts).toHaveLength(1);
				fireEvent.click(getByRole(container, "button", { name: "Retry" }));
				yield* Effect.promise(() =>
					waitFor(() => expect(container.querySelector("p")?.textContent).toBe("idle")),
				);
				const submittedAt = attempts[0]?.submittedAt;
				expect(attempts).toEqual<unknown>(
					Array.from({ length: 2 }, () => ({
						submittedAt,
						input: { value: 0 },
						submissionId: "submission-1",
					})),
				);
				fireEvent.click(getByRole(container, "button", { name: "Submit" }));
				yield* Effect.promise(() => waitFor(() => expect(attempts).toHaveLength(3)));
				expect(attempts[2]?.submissionId).toBe("submission-2");
			}),
		testTimeout,
	);

	it.live(
		"settles definite failures as final and retains every unknown outcome",
		() =>
			Effect.gen(function* () {
				const attempts: RyotSubmission<{ value: number }>[] = [];
				let identity = 0;
				const failures = [
					new ChangesConflict({ conflict: "entity-stale" }),
					new RyotClientError({ reason: "transport" }),
					new RyotClientError({ reason: "protocol" }),
					new RyotClientError({ reason: "disposed" }),
					new RyotClientError({ reason: "malformed-result" }),
					new Error("unclassified"),
				];
				const mutation = createRyotMutation<RyotSubmission<{ value: number }>, boolean, Error>(
					({ input }) =>
						Effect.suspend(() => {
							attempts.push(input);
							const failure = failures[attempts.length - 1];
							return failure === undefined ? Effect.succeed(true) : Effect.fail(failure);
						}),
				);
				const View = () => {
					const submission = useRyotSubmission(mutation, {
						createId: () => `submission-${++identity}`,
					});
					const { error } = submission;
					return (
						<>
							<p>{submission.status}</p>
							<output>
								{error instanceof RyotClientError ? error.reason : (error?.message ?? "")}
							</output>
							<button onClick={() => submission.submit({ value: 0 })}>Submit</button>
							<button onClick={submission.retry}>Retry</button>
							<button onClick={submission.reset}>Reset</button>
						</>
					);
				};
				const { container } = render(<View />);
				const status = () => container.querySelector("p")?.textContent;
				const error = () => container.querySelector("output")?.textContent;
				fireEvent.click(getByRole(container, "button", { name: "Submit" }));
				yield* Effect.promise(() =>
					waitFor(() => {
						expect(error()).toBe("changes-conflict");
						expect(status()).toBe("idle");
					}),
				);
				fireEvent.click(getByRole(container, "button", { name: "Retry" }));
				expect(attempts).toHaveLength(1);
				fireEvent.click(getByRole(container, "button", { name: "Reset" }));
				expect(error()).toBe("");
				fireEvent.click(getByRole(container, "button", { name: "Submit" }));
				for (const [index, reason] of [
					"transport",
					"protocol",
					"disposed",
					"malformed-result",
					"unclassified",
				].entries()) {
					yield* Effect.promise(() =>
						waitFor(() => {
							expect(error()).toBe(reason);
							expect(status()).toBe("retained");
						}),
					);
					expect(attempts).toHaveLength(index + 2);
					fireEvent.click(getByRole(container, "button", { name: "Retry" }));
				}
				yield* Effect.promise(() => waitFor(() => expect(status()).toBe("idle")));
				expect(attempts).toHaveLength(7);
				expect(attempts.slice(1).map(({ submissionId }) => submissionId)).toEqual(
					Array.from({ length: 6 }, () => "submission-2"),
				);
				expect(attempts[6]).toEqual(attempts[1]);
			}),
		testTimeout,
	);

	it.live(
		"shares a query atom and refetches it on demand",
		() =>
			Effect.gen(function* () {
				let calls = 0;
				let latest: undefined | RyotQueryResult<number>;
				const query = createRyotQuery(() => Effect.sync(() => ++calls));
				const View = () => {
					const result = useRyotQuery(query);
					useEffect(() => {
						latest = result;
					});
					return <p>{result.data ?? "pending"}</p>;
				};
				const { container } = render(
					<>
						<View />
						<View />
					</>,
				);
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("11")));
				expect(calls).toBe(1);
				act(() => latest?.refetch());
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("22")));
			}),
		testTimeout,
	);

	it.live(
		"supplies host services and keeps query cache identity stable across service changes",
		() =>
			Effect.gen(function* () {
				type HostServices = { readonly value: string };
				const HostServices = Context.Service<HostServices>("test/HostServices");
				let calls = 0;
				let latest: undefined | RyotQueryResult<string>;
				const query = createRyotHostQuery<{ readonly page: number }, string, HostServices>(
					({ input, hostServices }) =>
						Effect.sync(() => {
							calls++;
							return `${hostServices.value}:${input.page}`;
						}),
					{ hostServices: HostServices },
				);
				const View = () => {
					const result = useRyotQuery(query, { page: 1 });
					useEffect(() => {
						latest = result;
					});
					return <p>{result.data ?? "pending"}</p>;
				};
				const clock = makeClock();
				const { root, container } = render(
					<View />,
					clock,
					Context.make(HostServices, { value: "first" }),
				);
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("first:1")));
				act(() =>
					root.render(
						<RyotProvider
							runtime={clock.runtime}
							hostServices={Context.make(HostServices, { value: "second" })}
						>
							<View />
						</RyotProvider>,
					),
				);
				expect(calls).toBe(1);
				act(() => latest?.refetch());
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("second:1")));
			}),
		testTimeout,
	);

	it.live(
		"retains loaded data through pending and failed refreshes without leaking across inputs",
		() =>
			Effect.gen(function* () {
				const requests: Array<{
					readonly input: string;
					readonly resume: (result: Effect.Effect<string, RyotClientError>) => void;
				}> = [];
				let latest: undefined | RyotQueryResult<string>;
				const query = createRyotQuery<string, string>(({ input }) =>
					Effect.callback<string, RyotClientError>((resume) => {
						requests.push({ input, resume });
					}),
				);
				const View = ({ input }: { readonly input: string }) => {
					const result = useRyotQuery(query, input);
					useEffect(() => {
						latest = result;
					});
					return <p>{result.data ?? "loading"}</p>;
				};
				const { root, clock, container } = render(<View input="first" />);
				expect(container.textContent).toBe("loading");
				act(() => requests[0]?.resume(Effect.succeed("loaded")));
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("loaded")));
				act(() => latest?.refetch());
				expect(requests).toHaveLength(2);
				expect(container.textContent).toBe("loaded");
				expect(latest).toMatchObject({ isPending: false, isFetching: true, status: "success" });
				act(() => requests[1]?.resume(Effect.fail(new RyotClientError({ reason: "transport" }))));
				yield* Effect.promise(() => waitFor(() => expect(latest?.isError).toBe(true)));
				expect(container.textContent).toBe("loaded");
				expect(latest).toMatchObject({ isPending: false, isFetching: false });
				act(() => latest?.refetch());
				expect(container.textContent).toBe("loaded");
				act(() => requests[2]?.resume(Effect.succeed("updated")));
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("updated")));
				act(() =>
					root.render(
						<RyotProvider runtime={clock.runtime}>
							<View input="second" />
						</RyotProvider>,
					),
				);
				expect(requests.at(-1)?.input).toBe("second");
				expect(container.textContent).toBe("loading");
				expect(latest).toMatchObject({ isPending: true, data: undefined, isFetching: true });
			}),
		testTimeout,
	);

	it.live(
		"reads the provider clock on each execution without changing query identity",
		() =>
			Effect.gen(function* () {
				const clock = makeClock();
				let latest: undefined | RyotQueryResult<number>;
				let calls = 0;
				const query = createRyotQuery(({ schedule }) =>
					Effect.sync(() => {
						calls++;
						return schedule.now();
					}),
				);
				const View = () => {
					const result = useRyotQuery(query);
					useEffect(() => {
						latest = result;
					});
					return <p>{result.data}</p>;
				};
				const { container } = render(<View />, clock);
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("0")));
				yield* Effect.promise(() => clock.advance(1_000));
				expect(container.textContent).toBe("0");
				expect(calls).toBe(1);
				act(() => latest?.refetch());
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("1000")));
				expect(calls).toBe(2);
			}),
		testTimeout,
	);

	it.live(
		"interrupts superseded requests and ignores their late completion",
		() =>
			Effect.gen(function* () {
				const requests: Array<{
					readonly signal: AbortSignal;
					readonly resume: (value: string) => void;
				}> = [];
				let latest: undefined | RyotQueryResult<string>;
				const query = createRyotQuery(
					() =>
						Effect.callback<string>((resume, signal) => {
							requests.push({ signal, resume: (value) => resume(Effect.succeed(value)) });
						}),
					{ initialData: () => "hydrated" },
				);
				const View = () => {
					const result = useRyotQuery(query);
					useEffect(() => {
						latest = result;
					});
					return <p>{result.data}</p>;
				};
				const { container } = render(<View />);
				expect(container.textContent).toBe("hydrated");
				act(() => latest?.refetch());
				yield* Effect.promise(() => waitFor(() => expect(requests).toHaveLength(1)));
				act(() => latest?.refetch());
				yield* Effect.promise(() => waitFor(() => expect(requests).toHaveLength(2)));
				expect(requests[0]?.signal.aborted).toBe(true);
				yield* Effect.promise(() =>
					act(() => {
						requests[1]?.resume("current");
						return Promise.resolve();
					}),
				);
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("current")));
				yield* Effect.promise(() =>
					act(() => {
						requests[0]?.resume("stale");
						return Promise.resolve();
					}),
				);
				expect(container.textContent).toBe("current");
			}),
		testTimeout,
	);

	it.live(
		"keeps the initial hydration through a query refresh",
		() =>
			Effect.gen(function* () {
				let calls = 0;
				let latest: undefined | RyotQueryResult<number>;
				const query = createRyotQuery(() => Effect.sync(() => ++calls), { initialData: () => 0 });
				const View = () => {
					const result = useRyotQuery(query);
					useEffect(() => {
						latest = result;
					});
					return <p>{result.data}</p>;
				};
				const { container } = render(<View />);
				expect(container.textContent).toBe("0");
				expect(calls).toBe(0);
				act(() => latest?.refetch());
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("1")));
			}),
		testTimeout,
	);

	it.live(
		"resolves a capability mutation after the page's queries reload",
		() =>
			Effect.gen(function* () {
				let calls = 0;
				const clock = makeClock({
					invokeOperation: () => Effect.succeed({ value: "saved", committed: { events: [] } }),
				});
				const query = createRyotQuery(() => Effect.sync(() => ++calls));
				const View = () => <p>{useRyotQuery(query).data ?? "pending"}</p>;
				const { container } = render(<View />, clock);
				yield* Effect.promise(() => clock.advance(0));
				yield* clock.client.operations.invoke({
					input: {},
					contract: defineOperationContract({
						operationSlug: "save",
						output: Schema.String,
						input: Schema.Struct({}),
						packageId: PluginPackageId.make("test/fixture"),
					}),
				});
				expect(calls).toBe(2);
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("2")));
			}),
		testTimeout,
	);

	it.live(
		"runs a sequential mutation with typed failures and one capability completion hint",
		() =>
			Effect.gen(function* () {
				let hints = 0;
				let latest: undefined | RyotMutationResult<string, string>;
				const clock = makeClock({
					invokeOperation: ({ input }) =>
						Effect.succeed({ value: input, committed: { events: [] } }),
				});
				clock.client.mutationCompleted.subscribe({
					hint: () => undefined,
					refresh: () => Effect.sync(() => hints++),
				});
				const mutation = createRyotMutation<string, string>(({ input, client }) =>
					Effect.gen(function* () {
						const first = yield* client.operations.invoke({
							input,
							contract: defineOperationContract({
								input: Schema.String,
								output: Schema.String,
								operationSlug: "first",
								packageId: PluginPackageId.make("test/fixture"),
							}),
						});
						const second = yield* client.operations.invoke({
							input: first,
							contract: defineOperationContract({
								input: Schema.String,
								output: Schema.String,
								operationSlug: "second",
								packageId: PluginPackageId.make("test/fixture"),
							}),
						});
						return second;
					}),
				);
				const View = () => {
					const result = useRyotMutation(mutation);
					useEffect(() => {
						latest = result;
					});
					return <p>{result.status}</p>;
				};
				const { container } = render(<View />, clock);
				const context = yield* Effect.context();
				const effect =
					latest?.mutateEffect("saved") ?? Effect.die(new Error("Mutation hook did not mount"));
				const result = yield* Effect.promise(() =>
					act(() => Effect.runPromiseWith(context)(effect)),
				);
				expect(result).toBe("saved");
				expect(container.textContent).toBe("success");
				expect(hints).toBe(2);
			}),
		testTimeout,
	);

	it.live(
		"surfaces a tagged mutation failure and reset",
		() =>
			Effect.gen(function* () {
				let latest: undefined | RyotMutationResult<string, string>;
				const mutation = createRyotMutation<string, string>(() =>
					Effect.fail(new RyotClientError({ reason: "quota" })),
				);
				const View = () => {
					const result = useRyotMutation(mutation);
					useEffect(() => {
						latest = result;
					});
					return (
						<p>{`${result.status}:${result.error instanceof RyotClientError ? result.error.reason : "none"}`}</p>
					);
				};
				const { container } = render(<View />);
				const context = yield* Effect.context();
				const effect =
					latest?.mutateEffect("failed") ?? Effect.die(new Error("Mutation hook did not mount"));
				const failure = yield* Effect.promise(() =>
					act(() =>
						Effect.runPromiseWith(context)(
							effect.pipe(
								Effect.match({ onFailure: (error) => error, onSuccess: (value) => value }),
							),
						),
					),
				);
				expect(failure).toMatchObject({ reason: "quota" });
				expect(container.textContent).toBe("error:quota");
				act(() => latest?.reset());
				expect(container.textContent).toBe("idle:none");
			}),
		testTimeout,
	);

	it.live(
		"reads and writes storage at the React boundary",
		() =>
			Effect.gen(function* () {
				const storage = createTestDeviceStorage([[ORDER_ENTRY, { order: "oldest" }]]);
				const clock = makeClock({ accessDeviceStorage: storage.accessDeviceStorage });
				const { container } = render(<OrderView writes={[{ order: "newest" }]} />, clock);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("oldest:none")),
				);
				yield* clickButton(container);
				expect(storage.entries.get(ORDER_ENTRY)).toEqual({ order: "newest" });
				expect(container.textContent).toBe("newest:none");
			}),
		testTimeout,
	);

	it.live(
		"restores the replaced value and reports the error when the host refuses a set",
		() =>
			Effect.gen(function* () {
				const storage = createTestDeviceStorage([[ORDER_ENTRY, { order: "oldest" }]]);
				let refuse = true;
				const clock = makeClock({
					accessDeviceStorage: (request) =>
						request.action === "set" && refuse
							? Effect.fail(new RyotClientError({ reason: "quota" }))
							: storage.accessDeviceStorage(request),
				});
				const { container } = render(<OrderView writes={[{ order: "newest" }]} />, clock);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("oldest:none")),
				);
				yield* clickButton(container);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("oldest:quota")),
				);
				expect(storage.entries.get(ORDER_ENTRY)).toEqual({ order: "oldest" });
				refuse = false;
				yield* clickButton(container);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("newest:none")),
				);
				expect(storage.entries.get(ORDER_ENTRY)).toEqual({ order: "newest" });
			}),
		testTimeout,
	);

	it.live(
		"restores the removed value and reports the error when the host refuses a remove",
		() =>
			Effect.gen(function* () {
				const storage = createTestDeviceStorage([[ORDER_ENTRY, { order: "oldest" }]]);
				const clock = makeClock({
					accessDeviceStorage: (request) =>
						request.action === "remove"
							? Effect.fail(new RyotClientError({ reason: "transport" }))
							: storage.accessDeviceStorage(request),
				});
				const { container } = render(<OrderView writes={[null]} />, clock);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("oldest:none")),
				);
				yield* clickButton(container);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("oldest:transport")),
				);
				expect(storage.entries.get(ORDER_ENTRY)).toEqual({ order: "oldest" });
			}),
		testTimeout,
	);

	it.live(
		"restores the last stored value when a later write in the same handler is refused",
		() =>
			Effect.gen(function* () {
				const storage = createTestDeviceStorage([[ORDER_ENTRY, { order: "oldest" }]]);
				const clock = makeClock({
					accessDeviceStorage: (request) =>
						request.action === "remove"
							? Effect.fail(new RyotClientError({ reason: "transport" }))
							: storage.accessDeviceStorage(request),
				});
				const { container } = render(<OrderView writes={[{ order: "newest" }, null]} />, clock);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("oldest:none")),
				);
				yield* clickButton(container);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("newest:transport")),
				);
				expect(storage.entries.get(ORDER_ENTRY)).toEqual({ order: "newest" });
			}),
		testTimeout,
	);

	it.live(
		"restores the stored value only when the latest of two refused writes fails",
		() =>
			Effect.gen(function* () {
				const storage = createRefusingDeviceStorage([[ORDER_ENTRY, { order: "oldest" }]]);
				const clock = makeClock({ accessDeviceStorage: storage.accessDeviceStorage });
				const { root, container } = render(<OrderView writes={[{ order: "newest" }]} />, clock);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("oldest:none")),
				);
				yield* clickButton(container);
				expect(container.textContent).toBe("newest:none");
				act(() =>
					root.render(
						<RyotProvider runtime={clock.runtime}>
							<OrderView writes={[null]} />
						</RyotProvider>,
					),
				);
				yield* clickButton(container);
				expect(container.textContent).toBe("unset:none");
				yield* storage.refuse(0, "quota");
				expect(container.textContent).toBe("unset:none");
				yield* storage.refuse(1, "transport");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("oldest:transport")),
				);
			}),
		testTimeout,
	);

	it.live(
		"keeps an in-flight write's rollback after a later value fails to encode",
		() =>
			Effect.gen(function* () {
				const storage = createRefusingDeviceStorage([['["fixture","label"]', "kept"]]);
				const clock = makeClock({ accessDeviceStorage: storage.accessDeviceStorage });
				const { root, container } = render(<LabelView writes={["next"]} />, clock);
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("kept:none")));
				yield* clickButton(container);
				expect(container.textContent).toBe("next:none");
				act(() =>
					root.render(
						<RyotProvider runtime={clock.runtime}>
							<LabelView writes={[""]} />
						</RyotProvider>,
					),
				);
				yield* clickButton(container);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("next:invalid-input")),
				);
				yield* storage.refuse(0, "quota");
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("kept:quota")),
				);
			}),
		testTimeout,
	);

	it.live(
		"reports a value the schema cannot encode as invalid input without writing it",
		() =>
			Effect.gen(function* () {
				const storage = createTestDeviceStorage([['["fixture","label"]', "kept"]]);
				const clock = makeClock({ accessDeviceStorage: storage.accessDeviceStorage });
				const { container } = render(<LabelView writes={[""]} />, clock);
				yield* Effect.promise(() => waitFor(() => expect(container.textContent).toBe("kept:none")));
				yield* clickButton(container);
				yield* Effect.promise(() =>
					waitFor(() => expect(container.textContent).toBe("kept:invalid-input")),
				);
				expect(storage.entries.get('["fixture","label"]')).toBe("kept");
			}),
		testTimeout,
	);
});
