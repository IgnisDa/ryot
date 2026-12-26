import { type RyotClient, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { useRyot, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import type { PluginId } from "@ryot-io/plugin-kit/schema";
import { useCallback, useEffect, useRef, useState } from "react";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { type PickerPreset, PickerPresetsSchema } from "./picker-model";

const PRESETS_STORAGE_KEY = "fitness-workout-exercise-picker-presets";

const readPresets = (client: RyotClient, pluginId: PluginId) =>
	Effect.gen(function* () {
		const stored = yield* client.deviceStorage.get(pluginId, PRESETS_STORAGE_KEY);
		if (stored === null) {
			return [];
		}
		return yield* Schema.decodeUnknownEffect(PickerPresetsSchema)(stored).pipe(
			Effect.mapError(() => new RyotClientError({ reason: "malformed-result" })),
		);
	});

export function usePickerPresets() {
	const client = useRyot();
	const schedule = useRyotSchedule();
	const { pluginId } = client.pluginIdentity(PLUGIN_PACKAGE_ID);
	const writing = useRef(false);
	const [presets, setPresets] = useState<readonly PickerPreset[]>([]);
	const [status, setStatus] = useState<"error" | "ready" | "loading">("loading");
	const [writeError, setWriteError] = useState(false);
	const [pendingWrite, setPendingWrite] = useState<null | readonly PickerPreset[]>(null);

	const reload = useCallback(
		() =>
			schedule.run(
				Effect.sync(() => setStatus("loading")).pipe(
					Effect.andThen(readPresets(client, pluginId)),
					Effect.match({
						onFailure: () => setStatus("error"),
						onSuccess: (value) => {
							setPresets(value);
							setStatus("ready");
						},
					}),
				),
				() => undefined,
			),
		[client, pluginId, schedule],
	);

	useEffect(() => reload(), [reload]);

	const persist = (next: readonly PickerPreset[]) => {
		if (writing.current) {
			return false;
		}
		writing.current = true;
		setPendingWrite(next);
		setWriteError(false);
		schedule.run(
			Schema.encodeEffect(PickerPresetsSchema)(next).pipe(
				Effect.flatMap((encoded) =>
					client.deviceStorage.set(pluginId, PRESETS_STORAGE_KEY, encoded),
				),
				Effect.match({
					onFailure: () => setWriteError(true),
					onSuccess: () => {
						setPresets(next);
						setPendingWrite(null);
					},
				}),
			),
			() => {
				writing.current = false;
			},
		);
		return true;
	};

	return {
		status,
		reload,
		presets,
		writeError,
		canWrite: status === "ready" && pendingWrite === null,
		add: (preset: PickerPreset) => persist([...presets, preset]),
		retryWrite: () => {
			if (pendingWrite !== null) {
				persist(pendingWrite);
			}
		},
		remove: (id: string) => {
			const next = presets.filter((preset) => preset.id !== id);
			return next.length !== presets.length && persist(next);
		},
	};
}
