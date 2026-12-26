import { testFormatters, testKernelText } from "@ryot-io/kernel-messages/testing";
import {
	type ManagedAssetLocator,
	RyotClientError,
	type RyotSchedule,
} from "@ryot-io/plugin-client-sdk";
import type {
	PluginDeviceRequest,
	PluginDeviceResult,
	PluginNavigationTarget,
} from "@ryot-io/plugin-client-sdk/plugin";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { PluginId, PluginPackageId, TimeZone } from "@ryot-io/plugin-kit/schema";

import { createWorkoutEditorController } from "../../client/workout-editor/controller";
import type { WorkoutEditorControllerPorts } from "../../client/workout-editor/controller-types";
import { preferenceSettings, startTime } from "./draft-fixtures";
import { testFitnessText } from "./test-text";

const noopSchedule: Pick<RyotSchedule, "run" | "after"> = {
	run: () => () => undefined,
	after: () => () => undefined,
};

const unsupportedIosActivity = () => Effect.succeed({ status: "unsupported" } as const);

const defaultTarget: PluginNavigationTarget = {
	search: "",
	path: "/workout",
	kind: "plugin-route",
	packageId: PluginPackageId.make("ryot/fitness"),
};

export const controllerHarness = (
	options: {
		readonly pro?: boolean;
		readonly stored?: unknown;
		readonly events?: string[];
		readonly pluginId?: PluginId;
		readonly onRemove?: () => void;
		readonly onRead?: () => unknown;
		readonly foreground?: () => boolean;
		readonly target?: PluginNavigationTarget;
		readonly now?: Effect.Effect<number, unknown>;
		readonly remove?: Effect.Effect<void, unknown>;
		readonly save?: WorkoutEditorControllerPorts["save"];
		readonly schedule?: Pick<RyotSchedule, "run" | "after">;
		readonly onWrite?: (value: string) => Effect.Effect<void, unknown>;
		readonly upload?: () => Effect.Effect<ManagedAssetLocator, RyotClientError>;
		readonly iosLiveActivities?: WorkoutEditorControllerPorts["iosLiveActivities"];
		readonly device?: (request: PluginDeviceRequest) => Effect.Effect<PluginDeviceResult>;
	} = {},
) => {
	let stored: unknown = options.stored ?? null;
	let reads = 0;
	let removals = 0;
	const writes: string[] = [];
	const submissions: Parameters<WorkoutEditorControllerPorts["save"]>[0][] = [];
	const controller = createWorkoutEditorController(testFormatters, {
		t: testKernelText,
		text: testFitnessText,
		feedback: () => Effect.void,
		target: options.target ?? defaultTarget,
		schedule: options.schedule ?? noopSchedule,
		foreground: options.foreground ?? (() => true),
		now: options.now ?? Effect.succeed(Date.parse(startTime)),
		pluginId: options.pluginId ?? PluginId.make("fitness-installation"),
		device: options.device ?? (() => Effect.succeed({ status: "done" })),
		upload:
			options.upload ??
			(() => Effect.fail(new RyotClientError({ reason: "unsupported-capability" }))),
		refreshContext: Effect.succeed({
			pro: options.pro ?? true,
			settings: preferenceSettings,
			timeZone: TimeZone.make("UTC"),
		}),
		save: (input) =>
			Effect.gen(function* () {
				submissions.push(input);
				return yield* options.save?.(input) ?? Effect.fail("save unavailable");
			}),
		iosLiveActivities: options.iosLiveActivities ?? {
			end: unsupportedIosActivity,
			list: unsupportedIosActivity,
			start: unsupportedIosActivity,
			update: unsupportedIosActivity,
			availability: unsupportedIosActivity,
		},
		storage: {
			read: Effect.sync(() => {
				reads += 1;
				return options.onRead?.() ?? stored;
			}),
			remove: Effect.gen(function* () {
				removals += 1;
				if (options.remove !== undefined) {
					yield* options.remove;
				}
				options.onRemove?.();
				stored = null;
			}),
			write: (value) =>
				Effect.gen(function* () {
					writes.push(value);
					options.events?.push("write");
					if (options.onWrite !== undefined) {
						yield* options.onWrite(value);
					}
					stored = value;
				}),
		},
	});
	return {
		writes,
		controller,
		submissions,
		read: () => stored,
		get reads() {
			return reads;
		},
		get stored() {
			return stored;
		},
		get removals() {
			return removals;
		},
	};
};
