import type { PreparedClientPage } from "@ryot-io/contract/modules/pages/schemas";
import { JsonValue } from "@ryot-io/contract/schema/json";
import {
	DEVICE_STORAGE_VALUE_MAX_BYTES,
	type DeviceStorageOutcome,
	type DeviceStorageRequest,
} from "@ryot-io/plugin-client-contract";
import { utf8ByteLength } from "@ryot-io/ts-utils/bytes";
import { Effect, Schema } from "effect";

import type { ApiScope } from "#/api/scope";
import type { ClientStorage } from "#/persistence/storage";

import { hasPluginContributor, invalidRequest } from "./plugin-contributor";

const encodeValue = Schema.encodeEffect(Schema.fromJsonString(JsonValue));

export const deviceStorageOutcome = (
	storage: ClientStorage["Service"],
	scope: ApiScope,
	contributors: PreparedClientPage["identity"]["contributors"],
	request: DeviceStorageRequest,
): Effect.Effect<DeviceStorageOutcome> =>
	Effect.gen(function* () {
		if (!hasPluginContributor(contributors, request.pluginId)) {
			return invalidRequest;
		}
		if (request.action === "get") {
			return yield* storage
				.getDeviceStorageValue(scope, request.pluginId, request.key)
				.pipe(
					Effect.match({
						onSuccess: (value) => ({ value, outcome: "success" }) as const,
						onFailure: () => ({ outcome: "failure", reason: "transport" }) as const,
					}),
				);
		}
		if (request.action === "remove") {
			return yield* storage
				.removeDeviceStorageValue(scope, request.pluginId, request.key)
				.pipe(
					Effect.match({
						onSuccess: () => ({ value: null, outcome: "success" }) as const,
						onFailure: () => ({ outcome: "failure", reason: "transport" }) as const,
					}),
				);
		}
		const encoded = yield* encodeValue(request.value).pipe(Effect.orDie);
		if (utf8ByteLength(encoded) > DEVICE_STORAGE_VALUE_MAX_BYTES) {
			return invalidRequest;
		}
		return yield* storage
			.setDeviceStorageValue(scope, request.pluginId, request.key, request.value)
			.pipe(
				Effect.match({
					onSuccess: () => ({ value: null, outcome: "success" }) as const,
					onFailure: (error) =>
						({
							outcome: "failure",
							reason: error._tag === "DeviceStorageQuotaError" ? "quota" : "transport",
						}) as const,
				}),
			);
	});
