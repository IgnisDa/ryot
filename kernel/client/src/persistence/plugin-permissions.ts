import type { PluginClientCapability } from "@ryot-io/contract/modules/plugins/manifest";
import { createListeners } from "@ryot-io/ts-utils/listeners";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Option, Schema } from "effect";

import { type ApiScope, apiScopeKey } from "#/api/scope";

import type { BrowserStorage } from "./storage";

const decisions = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Boolean));
const decode = Schema.decodeUnknownOption(decisions);
const decodeKey = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));

export const devicePermissionKey = (installation: string, capability: PluginClientCapability) =>
	JSON.stringify([installation, capability]);
const dataPermissionKey = (owners: readonly string[]) =>
	JSON.stringify(["data", ...sortBy(owners, (id) => id)]);
const dataOwners = (id: string): readonly string[] => {
	const [kind, ...owners] = Option.getOrElse(decodeKey(id), (): readonly string[] => []);
	return kind === "data" ? owners : [];
};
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
	const allowsData = (scope: ApiScope, owners: readonly string[]) =>
		Object.entries(read(scope)).some(([id, allowed]) => {
			const approved = dataOwners(id);
			return allowed && owners.every((owner) => approved.includes(owner));
		});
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
		allowsData,
		clear(scope: ApiScope) {
			storage?.removeItem(key(scope));
			listeners.notify();
		},
		decide(scope: ApiScope, id: string, allow: boolean) {
			return save(scope, { ...read(scope), [id]: allow });
		},
		allowData(scope: ApiScope, owners: readonly string[]) {
			return save(scope, { ...read(scope), [dataPermissionKey(owners)]: true });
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
				const owners = dataOwners(id);
				if (!owners.includes(installation)) {
					continue;
				}
				delete values[id];
				const remaining = owners.filter((owner) => owner !== installation);
				if (remaining.length > 0) {
					values[dataPermissionKey(remaining)] = true;
				}
			}
			return save(scope, values);
		},
	};
}
