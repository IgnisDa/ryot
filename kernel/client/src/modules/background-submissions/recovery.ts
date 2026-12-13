import type { CaptureAnswers } from "@ryot-io/contract/modules/applications/schemas";
import { TrackerAnswers, TrackerField } from "@ryot-io/contract/modules/applications/trackers";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { Context, Option, Schema } from "effect";

import { type ApiScope, apiScopeKey } from "#/api/scope";

export const CAPTURE_RECOVERY_LIMIT = 20;

export type CapturedAnswers = {
	readonly title: string;
	readonly capture: CaptureAnswers;
	readonly fields: readonly TrackerField[];
};

type RecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const CaptureRecovery = Schema.Struct({
	title: Schema.String,
	savedAt: IsoUtcString,
	answers: TrackerAnswers,
	id: Schema.NonEmptyString,
	fields: Schema.Array(TrackerField).check(Schema.isMaxLength(32)),
}).check(
	Schema.makeFilter(
		({ fields, answers }) =>
			Object.keys(answers).length > 0 &&
			Object.keys(answers).every((id) => fields.some((field) => field.id === id)),
	),
);
export type CaptureRecovery = typeof CaptureRecovery.Type;

const CaptureRecoveries = Schema.fromJsonString(
	Schema.Array(CaptureRecovery).check(Schema.isMaxLength(CAPTURE_RECOVERY_LIMIT)),
);
const decodeRecoveries = Schema.decodeUnknownOption(CaptureRecoveries);
const encodeRecoveries = Schema.encodeOption(CaptureRecoveries);

export const CaptureRecoveryStorage = Context.Reference<undefined | RecoveryStorage>(
	"@ryot-io/kernel-client/modules/background-submissions/recovery/CaptureRecoveryStorage",
	{
		defaultValue: () => {
			try {
				return globalThis.sessionStorage;
			} catch {
				return undefined;
			}
		},
	},
);

const recoveriesKey = (scope: ApiScope) => `ryot:capture-recoveries:${apiScopeKey(scope)}`;

export const captureRecovery = (
	id: string,
	savedAt: string,
	captured: CapturedAnswers,
): undefined | CaptureRecovery => {
	const { answers } = captured.capture;
	const fields = captured.fields.filter((field) => Object.hasOwn(answers, field.id));
	return Object.keys(answers).length === 0 || fields.length !== Object.keys(answers).length
		? undefined
		: { id, fields, answers, savedAt, title: captured.title };
};

export const readCaptureRecoveries = (
	storage: undefined | RecoveryStorage,
	scope: ApiScope,
): readonly CaptureRecovery[] => {
	try {
		const raw = storage?.getItem(recoveriesKey(scope));
		return raw === null || raw === undefined
			? []
			: Option.getOrElse(decodeRecoveries(raw), () => []);
	} catch {
		return [];
	}
};

export const writeCaptureRecoveries = (
	storage: undefined | RecoveryStorage,
	scope: ApiScope,
	recoveries: readonly CaptureRecovery[],
) => {
	try {
		if (recoveries.length === 0) {
			storage?.removeItem(recoveriesKey(scope));
			return;
		}
		Option.map(encodeRecoveries(recoveries), (raw) => storage?.setItem(recoveriesKey(scope), raw));
	} catch {
		// Without session storage the answers stay recoverable until this page is reloaded.
	}
};
