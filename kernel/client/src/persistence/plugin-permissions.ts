import type { PluginClientCapability } from "@ryot-io/contract/modules/plugins/manifest";
import { createListeners } from "@ryot-io/ts-utils/listeners";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Option, Schema } from "effect";

import { type ApiScope, apiScopeKey } from "#/api/scope";

import type { BrowserStorage } from "./storage";

const decisions = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Boolean));
const decode = Schema.decodeUnknownOption(decisions);

export const devicePermissionKey = (installation: string, capability: PluginClientCapability) =>
	JSON.stringify([installation, capability]);
export const dataPermissionKey = (owners: readonly string[]) =>
	JSON.stringify(["data", ...sortBy(owners, (id) => id)]);
export const includesInstallation = (id: string, installation: string) =>
	id.startsWith('["data",') && id.includes(JSON.stringify(installation));
const key = (scope: ApiScope) => "ryot:plugin-permissions:" + apiScopeKey(scope);
export function createPluginPermissions(storage: undefined | BrowserStorage) {
	const listeners = createListeners();

	const snapshot = (scope: ApiScope) => {
		try {
			return storage?.getItem(key(scope)) ?? "{}";
		} catch {
			return "{}";
		}
	};
	const read = (scope: ApiScope) =>
		Option.getOrElse(decode(snapshot(scope)), (): Record<string, boolean> => ({}));
	const decision = (scope: ApiScope, id: string): boolean | undefined => read(scope)[id];
	function save(scope: ApiScope, values: Record<string, boolean>) {
		try {
			if (!storage) {
				return false;
			}
			storage.setItem(key(scope), JSON.stringify(values));
		} catch {
			return false;
		}
		listeners.notify();
		return true;
	}
	return {
		read,
		decision,
		snapshot,
		clear(scope: ApiScope) {
			storage?.removeItem(key(scope));
			listeners.notify();
		},
		decide(scope: ApiScope, id: string, allow: boolean) {
			return save(scope, { ...read(scope), [id]: allow });
		},
		subscribe: (listener: () => void) => {
			const remove = listeners.subscribe(listener);
			globalThis.addEventListener("storage", listener);
			return () => {
				remove();
				globalThis.removeEventListener("storage", listener);
			};
		},
		revokeData(scope: ApiScope, installation: string) {
			const values = { ...read(scope) };
			for (const id of Object.keys(values)) {
				if (includesInstallation(id, installation)) {
					delete values[id];
				}
			}
			return save(scope, values);
		},
	};
}
