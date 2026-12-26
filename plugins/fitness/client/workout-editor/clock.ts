import type { Formatters } from "@ryot-io/plugin-client-sdk/react";
import { formatDate } from "@ryot-io/plugin-ui-sdk/datetime";

export const maxDateMillis = 8.64e15;

export const toIso = (millis: number) => new Date(millis).toISOString();

export const isoAt = (millis: number) =>
	Number.isFinite(millis) && Math.abs(millis) <= maxDateMillis ? toIso(millis) : undefined;

export const clockTime = (formatters: Formatters, iso: string | undefined, timeZone: string) =>
	iso === undefined ? undefined : formatDate(formatters, "time", iso, timeZone);
