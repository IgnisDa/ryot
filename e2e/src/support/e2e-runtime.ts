import { BunChildProcessSpawner, BunCrypto, BunFileSystem, BunPath } from "@effect/platform-bun";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { Config, Context, Effect, Exit, Layer, Option, Scope } from "effect";
import { chromium, Playwright, PlaywrightSpawner } from "effect-playwright";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";

export const TestName = Context.Reference<string>("ryot/e2e/TestName", {
	defaultValue: () => "unnamed",
});

type RecordTrace = (
	context: Playwright.BrowserContext,
) => Effect.Effect<void, Playwright.PlaywrightError, Scope.Scope>;

/** With E2E_TRACE_DIRECTORY set, records a trace of a context, kept only when its test fails. */
export class ContextTracing extends Context.Service<
	ContextTracing,
	{ readonly record: null | RecordTrace }
>()("@ryot-io/e2e/support/e2e-runtime/ContextTracing") {
	static readonly layer = Layer.effect(
		this,
		Effect.gen(function* () {
			const random = yield* SecureRandom.SecureRandom;
			const directory = yield* Config.option(Config.String("E2E_TRACE_DIRECTORY"));
			if (Option.isNone(directory)) {
				return { record: null };
			}
			const record: RecordTrace = Effect.fnUntraced(function* (context) {
				const name = yield* TestName;
				const suffix = (yield* random.uuidV4()).slice(0, 8);
				const path = `${directory.value}/${name.replaceAll(/[^\w-]+/g, "-").slice(0, 120)}-${suffix}.zip`;
				yield* context.tracing.start({ title: name, snapshots: true, screenshots: true });
				yield* Effect.addFinalizer((exit) =>
					context.tracing
						.stop(Exit.isFailure(exit) ? { path } : undefined)
						.pipe(Effect.ignore({ log: true })),
				);
			});
			return { record };
		}),
	).pipe(Layer.provide(BunCrypto.layerSecureRandom));
}

const traceContexts = (
	record: RecordTrace,
	scope: Scope.Scope,
	browser: Playwright.Browser,
): Playwright.Browser => {
	const newContext = (options?: Playwright.NewContextOptions) =>
		browser.newContext(options).pipe(Effect.tap(record));
	return {
		...browser,
		newContext,
		// A page from browser.newPage owns an implicit context, so trace one that lives with the browser.
		newPage: (options) =>
			newContext(options).pipe(
				Effect.flatMap((context) => context.newPage),
				Effect.provideService(Scope.Scope, scope),
			),
	};
};

const spawnerLayer = Layer.effect(
	PlaywrightSpawner.PlaywrightSpawner,
	Effect.gen(function* () {
		const spawner = yield* PlaywrightSpawner.PlaywrightSpawner;
		const { record } = yield* ContextTracing;
		return record === null
			? spawner
			: PlaywrightSpawner.PlaywrightSpawner.of({
					browser: Effect.zipWith(spawner.browser, Effect.scope, (browser, scope) =>
						traceContexts(record, scope, browser),
					),
				});
	}),
).pipe(Layer.provide(PlaywrightSpawner.layer(chromium)), Layer.provideMerge(ContextTracing.layer));

const e2eLayer = Layer.mergeAll(
	BunPath.layer,
	BunCrypto.layerSecureRandom,
	Playwright.layer,
	FetchHttpClient.layer,
	spawnerLayer,
	compilerPlatformLayer,
	BunChildProcessSpawner.layer.pipe(Layer.provide(Layer.merge(BunFileSystem.layer, BunPath.layer))),
);

export type E2eServices = Layer.Success<typeof e2eLayer>;

export const provideE2eServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	// @effect-diagnostics-next-line strictEffectProvide:off -- E2E tests, hooks, and scripts are the runtime entrypoints
	Effect.provide(effect, e2eLayer).pipe(
		// PlaywrightError has no message, so reports would group every browser failure under one.
		Effect.mapError((error) =>
			error instanceof Playwright.PlaywrightError && error.cause instanceof Error
				? error.cause
				: error,
		),
	);

export const runPromise = <A, E>(effect: Effect.Effect<A, E, E2eServices>) =>
	Effect.runPromise(provideE2eServices(effect));
