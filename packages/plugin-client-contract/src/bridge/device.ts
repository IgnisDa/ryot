import { PluginId } from "@ryot-io/contract/schema/brands";
import { IsoUtcString, strictStruct } from "@ryot-io/contract/schema/utils";
import { LocalMessage } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import { PluginNavigationTarget } from "../navigation";
import { PluginExportFile } from "./files";

const key = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));
const label = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));
const owner = { pluginId: PluginId };

export const PluginHapticKind = Schema.Literals(["impact", "selection"]);
export type PluginHapticKind = typeof PluginHapticKind.Type;

const variants = [
	strictStruct({ ...PluginExportFile.fields, action: Schema.Literal("export-file") }),
	strictStruct({
		...owner,
		key,
		title: label,
		deadline: IsoUtcString,
		audible: Schema.Boolean,
		target: PluginNavigationTarget,
		action: Schema.Literal("schedule"),
		body: Schema.String.check(Schema.isMaxLength(256)),
	}),
	strictStruct({ ...owner, key, action: Schema.Literal("cancel") }),
	strictStruct({ ...owner, action: Schema.Literal("allow-exact-alerts") }),
	strictStruct({ ...owner, enabled: Schema.Boolean, action: Schema.Literal("awake") }),
	strictStruct({ kind: PluginHapticKind, action: Schema.Literal("haptic") }),
	strictStruct({
		...owner,
		action: Schema.Literal("return-shortcut"),
		shortcut: Schema.NullOr(strictStruct({ label: LocalMessage, target: PluginNavigationTarget })),
	}),
] as const;

export const PluginDeviceRequest = Schema.Union(variants);
export type PluginDeviceRequest = typeof PluginDeviceRequest.Type;

export const PluginDeviceResult = strictStruct({
	/** Set on an inexact alert the person can make exact with `allow-exact-alerts`. */
	canAllowExact: Schema.optionalKey(Schema.Boolean),
	status: Schema.Literals(["done", "scheduled", "inexact", "denied", "unsupported"]),
});
export type PluginDeviceResult = typeof PluginDeviceResult.Type;

const success = { value: PluginDeviceResult, outcome: Schema.Literal("success") };
const failure = {
	outcome: Schema.Literal("failure"),
	reason: Schema.Literals(["transport", "invalid-request", "malformed-result"]),
};
export const PluginDeviceOutcome = Schema.Union([strictStruct(success), strictStruct(failure)]);
export type PluginDeviceOutcome = typeof PluginDeviceOutcome.Type;

export const PluginBridgeDeviceRequest = Schema.Union(
	variants.map((variant) =>
		strictStruct({
			...variant.fields,
			requestId: Schema.String,
			type: Schema.Literal("device-request"),
		}),
	),
);
export const PluginBridgeDeviceResult = Schema.Union([
	strictStruct({ ...success, requestId: Schema.String, type: Schema.Literal("device-result") }),
	strictStruct({ ...failure, requestId: Schema.String, type: Schema.Literal("device-result") }),
]);

export const PluginBridgeFlushRequest = strictStruct({
	requestId: Schema.String,
	type: Schema.Literal("flush-request"),
});
export const PluginBridgeFlushResult = strictStruct({
	flushed: Schema.Boolean,
	requestId: Schema.String,
	type: Schema.Literal("flush-result"),
});

export const PluginBridgePersistenceState = strictStruct({
	enabled: Schema.Boolean,
	type: Schema.Literal("persistence-state"),
});
