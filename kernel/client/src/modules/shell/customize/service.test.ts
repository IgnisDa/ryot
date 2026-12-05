import { describe, expect } from "bun:test";

import type {
	ContractPathParams,
	ContractPayload,
	ContractSuccess,
} from "@ryot-app/contract/client";
import { PluginId, SavedViewId } from "@ryot-app/contract/schema/brands";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref } from "effect";

import { AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import { makePluginInstallationsApi, makeSavedViewsApi } from "#/api/ports.test-layer";
import type { ApiScope } from "#/api/scope";
import type { CustomizePlan } from "#/modules/shell/customize/customize-plan";
import { CustomizeSidebarService } from "#/modules/shell/customize/service";

const scope: ApiScope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };

type Call =
	| { readonly kind: "update"; readonly payload: ContractPayload<"savedViews", "update"> }
	| { readonly kind: "reorder"; readonly payload: ContractPayload<"savedViews", "reorder"> }
	| {
			readonly kind: "workspace";
			readonly payload: ContractPayload<"plugins", "updatePluginState">;
			readonly params: ContractPathParams<"plugins", "updatePluginState">;
	  };

const savedView: ContractSuccess<"savedViews", "update"> = { id: SavedViewId.make("view-1") };

const installation: ContractSuccess<"plugins", "updatePluginState"> = {
	id: "installation-1",
	pluginId: PluginId.make("plugin-1"),
};

const authFailure = Effect.fail(new AuthenticatedApiError({ cause: "boom" }));

class FakeCustomizeApis extends Context.Service<
	FakeCustomizeApis,
	{ readonly calls: Effect.Effect<ReadonlyArray<Call>> }
>()("@ryot-app/kernel-client/modules/shell/customize/service.test/FakeCustomizeApis") {}

const customizeLayer = (fail?: Call["kind"]) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const calls = yield* Ref.make<ReadonlyArray<Call>>([]);
			const record = <A>(call: Call, succeed: A) =>
				Ref.update(calls, (all) => [...all, call]).pipe(
					Effect.andThen(fail === call.kind ? authFailure : Effect.succeed(succeed)),
				);
			return Layer.merge(
				CustomizeSidebarService.layer.pipe(
					Layer.provide(
						Layer.mergeAll(
							makeSavedViewsApi({
								update: (_scope, request) => record({ kind: "update", ...request }, savedView),
								reorder: (_scope, request) =>
									record(
										{ kind: "reorder", ...request },
										{ references: request.payload.references },
									),
							}),
							makePluginInstallationsApi({
								update: (_scope, request) =>
									record({ kind: "workspace", ...request }, installation),
							}),
						),
					),
				),
				Layer.succeed(FakeCustomizeApis, { calls: Ref.get(calls) }),
			);
		}),
	);

const reference = (slug: string) => ({
	kind: "custom" as const,
	savedViewId: SavedViewId.make(slug),
});
const plan: CustomizePlan = {
	reorders: [{ references: [reference("all"), reference("recent")] }],
	workspaceUpdates: [
		{ installationId: "journal-installation", payload: { sortOrder: 0, isHidden: false } },
	],
	updates: [
		{ reference: reference("shows"), payload: { icon: "list", name: "Shows", isHidden: true } },
		{ reference: reference("all"), payload: { name: "All", icon: "list", isHidden: false } },
	],
};

describe("customize sidebar service", () => {
	layer(customizeLayer())((test) => {
		test.effect(
			"applies every visibility update before any reorder",
			() =>
				Effect.gen(function* () {
					const service = yield* CustomizeSidebarService;
					yield* service.save(scope, plan);

					expect(yield* (yield* FakeCustomizeApis).calls).toEqual([
						{
							kind: "update",
							payload: {
								icon: "list",
								name: "Shows",
								isHidden: true,
								reference: reference("shows"),
							},
						},
						{
							kind: "update",
							payload: { name: "All", icon: "list", isHidden: false, reference: reference("all") },
						},
						{ kind: "reorder", payload: { references: [reference("all"), reference("recent")] } },
						{
							kind: "workspace",
							payload: { sortOrder: 0, isHidden: false },
							params: { installationId: "journal-installation" },
						},
					]);
				}),
			testTimeout,
		);
	});

	layer(customizeLayer("update"))((test) => {
		test.effect(
			"stops at the first failed update rather than reordering a half-applied plan",
			() =>
				Effect.gen(function* () {
					const service = yield* CustomizeSidebarService;
					const failure = yield* Effect.flip(service.save(scope, plan));

					expect(failure.stage).toBe("update");
					expect((yield* (yield* FakeCustomizeApis).calls).map((call) => call.kind)).toEqual([
						"update",
					]);
				}),
			testTimeout,
		);
	});

	layer(customizeLayer("reorder"))((test) => {
		test.effect(
			"reports a failed reorder as a reorder failure",
			() =>
				Effect.gen(function* () {
					const service = yield* CustomizeSidebarService;
					const failure = yield* Effect.flip(service.save(scope, plan));

					expect(failure.stage).toBe("reorder");
				}),
			testTimeout,
		);
	});

	layer(customizeLayer("workspace"))((test) => {
		test.effect(
			"reports a failed workspace update as a workspace failure",
			() =>
				Effect.gen(function* () {
					const service = yield* CustomizeSidebarService;
					const failure = yield* Effect.flip(service.save(scope, plan));

					expect(failure.stage).toBe("workspace");
					expect((yield* (yield* FakeCustomizeApis).calls).map((call) => call.kind)).toEqual([
						"update",
						"update",
						"reorder",
						"workspace",
					]);
				}),
			testTimeout,
		);
	});
});
