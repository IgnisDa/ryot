import type { AuthoredPropertySchema } from "@ryot-io/contract/modules/plugins/manifest-text";
import {
	type PluginExecutionRequest,
	RequestValues,
} from "@ryot-io/contract/modules/ryotql/request";
import type { EntityWatch } from "@ryot-io/plugin-client-contract";
import type { Recipe } from "@ryot-io/ryotql";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type { RyotClient } from "../client/client";
import { RyotClientError } from "../client/errors";
import type { RyotSchedule } from "../schedule";

const staleTime = 30 * 1_000;
export const idleTTL = 5 * 60 * 1_000;
const queryTypeId = Symbol("@ryot-io/plugin-client-sdk/react/query");
const mutationTypeId = Symbol("@ryot-io/plugin-client-sdk/react/mutation");

export type RyotHostServices = Context.Context<never>;

export interface RyotQuery<Input, Data, Failure extends Error = RyotClientError> {
	readonly [queryTypeId]: {
		readonly data?: Data;
		readonly input?: Input;
		readonly failure?: Failure;
	};
}

export interface RyotMutation<Input, Data, Failure extends Error = RyotClientError> {
	readonly [mutationTypeId]: {
		readonly data?: Data;
		readonly input?: Input;
		readonly failure?: Failure;
	};
}

type MutationContext<Input> = QueryContext<Input>;

type HostContext<Base, HostServices> = Base & { readonly hostServices: HostServices };

type QueryContext<Input> = {
	readonly input: Input;
	readonly client: RyotClient;
	readonly schedule: RyotSchedule;
};

const requireHostServices = <HostServices>(
	hostServices: RyotHostServices,
	key: Context.Key<unknown, HostServices>,
) =>
	Option.match(Context.getOption(hostServices, key), {
		onSome: Effect.succeed,
		onNone: () => Effect.die(new Error(`RyotProvider is missing host service ${key.key}`)),
	});

export type RyotQueryOptions<Input, Data> = {
	/** Cancels in-flight work when the final consumer for an input unmounts. */
	readonly cancelOnUnmount?: boolean;
	readonly initialData?: (input: Input) => Data;
	readonly entityWatch?: (context: {
		readonly input: Input;
		readonly data: Data | undefined;
	}) => EntityWatch;
};

export const makeQueryAtom = <Data, Failure extends Error>(
	run: Effect.Effect<Data, Failure>,
	initialData?: Data,
	cancelOnUnmount = false,
	interested = false,
) => {
	const hydrated = new WeakSet<AtomRegistry.AtomRegistry>();
	const effect = Effect.flatMap(AtomRegistry.AtomRegistry, (registry) => {
		if (initialData !== undefined && !hydrated.has(registry)) {
			hydrated.add(registry);
			return Effect.succeed(initialData);
		}
		return run;
	});
	const source =
		initialData === undefined ? Atom.make(run) : Atom.make(effect, { initialValue: initialData });
	const requestSource = cancelOnUnmount ? source.pipe(Atom.setIdleTTL(0)) : source;
	if (interested) {
		return requestSource.pipe(Atom.setIdleTTL(cancelOnUnmount ? 0 : idleTTL));
	}
	if (initialData !== undefined || cancelOnUnmount) {
		return requestSource;
	}
	return requestSource.pipe(Atom.swr({ staleTime }), Atom.setIdleTTL(idleTTL));
};

class QueryDefinition<Input, Data, Failure extends Error> implements RyotQuery<
	Input,
	Data,
	Failure
> {
	readonly [queryTypeId] = {};

	constructor(
		readonly atom: (
			registry: AtomRegistry.AtomRegistry,
			client: RyotClient,
			schedule: RyotSchedule,
			hostServices: RyotHostServices,
			input: Input,
			cancelOnUnmount?: boolean,
		) => ReturnType<typeof makeQueryAtom<Data, Failure>>,
		readonly entityWatch?: RyotQueryOptions<Input, Data>["entityWatch"],
	) {}
}

export class MutationDefinition<Input, Data, Failure extends Error> implements RyotMutation<
	Input,
	Data,
	Failure
> {
	readonly [mutationTypeId] = {};

	constructor(
		readonly run: (
			input: Input,
			client: RyotClient,
			schedule: RyotSchedule,
			hostServices: RyotHostServices,
		) => Effect.Effect<Data, Failure>,
	) {}
}

export const isQueryDefinition = <Input, Data, Failure extends Error>(
	query: RyotQuery<Input, Data, Failure>,
): query is QueryDefinition<Input, Data, Failure> => query instanceof QueryDefinition;

export function createRyotMutation<Data, Failure extends Error = RyotClientError>(
	mutation: (context: Omit<MutationContext<void>, "input">) => Effect.Effect<Data, Failure>,
): RyotMutation<void, Data, Failure>;
export function createRyotMutation<Input, Data, Failure extends Error = RyotClientError>(
	mutation: (context: MutationContext<Input>) => Effect.Effect<Data, Failure>,
): RyotMutation<Input, Data, Failure>;
export function createRyotMutation<Input, Data, Failure extends Error = RyotClientError>(
	mutation: (context: MutationContext<Input>) => Effect.Effect<Data, Failure>,
) {
	return new MutationDefinition<Input, Data, Failure>((input, client, schedule) =>
		mutation({ input, client, schedule }),
	);
}

export const createRyotHostMutation = <
	Input,
	Data,
	HostServices,
	Failure extends Error = RyotClientError,
>(
	mutation: (
		context: HostContext<MutationContext<Input>, HostServices>,
	) => Effect.Effect<Data, Failure>,
	options: { readonly hostServices: Context.Key<unknown, HostServices> },
): RyotMutation<Input, Data, Failure> =>
	new MutationDefinition<Input, Data, Failure>((input, client, schedule, hostServices) =>
		Effect.flatMap(requireHostServices(hostServices, options.hostServices), (resolved) =>
			mutation({ input, client, schedule, hostServices: resolved }),
		),
	);

const defineQuery = <Input, Data, Failure extends Error>(
	run: (
		context: QueryContext<Input>,
		hostServices: RyotHostServices,
	) => Effect.Effect<Data, Failure>,
	options: undefined | RyotQueryOptions<Input, Data>,
	recipeIdentity?: { readonly documentHash: number; readonly query: string | undefined },
) => {
	type QuerySelection = {
		readonly input: Input;
		readonly cancelOnUnmount: boolean;
		readonly recipeIdentity: typeof recipeIdentity;
	};
	type ClientQueries = {
		schedule: RyotSchedule;
		hostServices: RyotHostServices;
		readonly inputs: (selection: QuerySelection) => ReturnType<typeof makeQueryAtom<Data, Failure>>;
	};
	const registries = new WeakMap<AtomRegistry.AtomRegistry, WeakMap<RyotClient, ClientQueries>>();
	return new QueryDefinition<Input, Data, Failure>(
		(
			registry,
			client,
			schedule,
			hostServices,
			input,
			cancelOnUnmount = options?.cancelOnUnmount ?? false,
		) => {
			let clients = registries.get(registry);
			if (!clients) {
				clients = new WeakMap();
				registries.set(registry, clients);
			}
			let clientQueries = clients.get(client);
			if (!clientQueries) {
				const current: ClientQueries = {
					schedule,
					hostServices,
					inputs: Atom.family((selection: QuerySelection) =>
						makeQueryAtom<Data, Failure>(
							Effect.suspend(() =>
								run(
									{ client, input: selection.input, schedule: current.schedule },
									current.hostServices,
								),
							),
							options?.initialData?.(selection.input),
							selection.cancelOnUnmount,
							options?.entityWatch !== undefined,
						),
					),
				};
				clientQueries = current;
				clients.set(client, clientQueries);
			}
			clientQueries.hostServices = hostServices;
			clientQueries.schedule = schedule;
			return clientQueries.inputs({ input, recipeIdentity, cancelOnUnmount });
		},
		options?.entityWatch,
	);
};

type RecipeQueryInput<Parameters extends AuthoredPropertySchema> = Omit<
	PluginExecutionRequest,
	"source" | "arguments"
> & { readonly arguments: Recipe.Arguments<Recipe<unknown, Parameters>> };
export function createRyotQuery<Data, const Parameters extends AuthoredPropertySchema>(
	recipe: Recipe<Data, Parameters>,
): RyotQuery<RecipeQueryInput<Parameters>, Data>;
export function createRyotQuery<Data, Failure extends Error = RyotClientError>(
	query: (context: Omit<QueryContext<void>, "input">) => Effect.Effect<Data, Failure>,
	options?: RyotQueryOptions<void, Data>,
): RyotQuery<void, Data, Failure>;
export function createRyotQuery<Input, Data, Failure extends Error = RyotClientError>(
	query: (context: QueryContext<Input>) => Effect.Effect<Data, Failure>,
	options?: RyotQueryOptions<Input, Data>,
): RyotQuery<Input, Data, Failure>;
export function createRyotQuery<Input, Data, Failure extends Error = RyotClientError>(
	query:
		| Recipe<Data, AuthoredPropertySchema>
		| ((context: QueryContext<Input>) => Effect.Effect<Data, Failure>),
	options?: RyotQueryOptions<Input, Data>,
) {
	if (typeof query !== "function") {
		type Values = Omit<PluginExecutionRequest, "source">;
		const decodeValues = Schema.decodeUnknownResult(
			Schema.fromJsonString(Schema.Struct(RequestValues)),
		);
		const cached = defineQuery<Result.Result<Values, RyotClientError>, Data, RyotClientError>(
			({ input, client }) =>
				Effect.fromResult(input).pipe(
					Effect.flatMap((values) =>
						client.data.execute(
							{
								...values,
								source: {
									kind: "inline",
									document: query.document,
									...(query.query === undefined ? {} : { query: query.query }),
								},
							},
							query.decode,
						),
					),
				),
			{ cancelOnUnmount: true },
			{ query: query.query, documentHash: Hash.hash(query.document) },
		);
		return new QueryDefinition<RecipeQueryInput<AuthoredPropertySchema>, Data, RyotClientError>(
			(registry, client, schedule, hostServices, input, cancelOnUnmount) => {
				const values = Result.try(() => JSON.stringify(input)).pipe(
					Result.flatMap(decodeValues),
					Result.mapError(() => new RyotClientError({ reason: "invalid-input" })),
				);
				return cached.atom(registry, client, schedule, hostServices, values, cancelOnUnmount);
			},
		);
	}
	return defineQuery<Input, Data, Failure>(query, options);
}

export const createRyotHostQuery = <
	Input,
	Data,
	HostServices,
	Failure extends Error = RyotClientError,
>(
	query: (context: HostContext<QueryContext<Input>, HostServices>) => Effect.Effect<Data, Failure>,
	options: RyotQueryOptions<Input, Data> & {
		readonly hostServices: Context.Key<unknown, HostServices>;
	},
): RyotQuery<Input, Data, Failure> =>
	defineQuery<Input, Data, Failure>(
		(context, hostServices) =>
			Effect.flatMap(requireHostServices(hostServices, options.hostServices), (resolved) =>
				query({ ...context, hostServices: resolved }),
			),
		options,
	);
