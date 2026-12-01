import {
	useFormatters,
	usePluginIdentity,
	usePluginUserSettings,
} from "@ryot-app/plugin-client-sdk/react";
import { Button, ChipRadioGroup, DurationField, Field, TagInput } from "@ryot-app/plugin-ui-sdk";
import { AppIcon } from "@ryot-app/plugin-ui-sdk/icon";
import { type ReactNode, useState } from "react";

import {
	type MediaActivityDetailKey,
	mediaActivityDetailKeys,
} from "../../../shared/activity-details";
import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import {
	ACTIVITY_DETAIL_TEXT_LIMIT,
	CONSUMED_ON_SOURCES_LIMIT,
	rememberedListSettingKey,
	rememberedSuggestions,
	uniqueIgnoringCase,
} from "../../../shared/remembered-lists";
import { useMediaCopy } from "../../messages";
import { completionExtentChoices } from "../activity-details";
import {
	activityDetailKeys,
	type ActivityDraft,
	activityRuntimeHint,
	type MediaActivityLogger,
} from "./state";

const UNRECORDED = "unrecorded";

/** The details shown in the sheet itself; the rest open behind More details. */
const prominentKeys = (
	logger: MediaActivityLogger,
	draft: ActivityDraft,
): readonly MediaActivityDetailKey[] => [
	...((logger.family === "flat" ? logger.prominentDetails : undefined) ?? ["consumedOn"]),
	...(draft.intent === "progress" ? (["timeSpent"] as const) : []),
];

/**
 * The detail fields the draft's record declares. Sources and platforms suggest the user's remembered
 * list after this title's and recent history, and platforms first the ones the title was released on.
 */
export function ActivityDetailFields(props: {
	readonly showAll?: true;
	readonly draft: ActivityDraft;
	readonly logger: MediaActivityLogger;
	readonly timeError: string | undefined;
	readonly context: MediaActivityLogContext;
	readonly onChange: (patch: Partial<ActivityDraft>) => void;
}) {
	const { draft, logger, context } = props;
	const copy = useMediaCopy();
	const { text } = copy;
	const formatters = useFormatters();
	const settings = usePluginUserSettings(usePluginIdentity(PLUGIN_PACKAGE_ID).pluginId);
	const [details, setDetails] = useState(false);
	const keys = activityDetailKeys(draft, context);
	const prominent = prominentKeys(logger, draft);
	const ordered = [
		...prominent.filter((key) => keys.includes(key)),
		...mediaActivityDetailKeys.filter((key) => keys.includes(key) && !prominent.includes(key)),
	];
	const remembered = (detail: "platform" | "consumedOn") => {
		const key = rememberedListSettingKey(detail, context.schemaSlug);
		return key === undefined ? undefined : settings.data?.[key];
	};
	const { verb } = logger.copy;
	const storefront = keys.includes("platform");
	const fields: Record<MediaActivityDetailKey, ReactNode> = {
		timeSpent:
			draft.intent === "progress" ? (
				<DurationField
					value={draft}
					key="timeSpent"
					error={props.timeError}
					onChange={props.onChange}
					label={text("log.time-cumulative")}
					hint={text("log.time-cumulative-hint")}
				/>
			) : (
				<DurationField
					value={draft}
					key="timeSpent"
					error={props.timeError}
					onChange={props.onChange}
					label={text("log.time-spent", { verb })}
					hint={activityRuntimeHint(text, formatters, context.runtime)}
				/>
			),
		platform: (
			<Field optional key="platform" label={text("property.platform")}>
				{(control) => (
					<TagInput
						{...control}
						maxItems={1}
						values={draft.platform}
						maxLength={ACTIVITY_DETAIL_TEXT_LIMIT}
						removeIcon={<AppIcon name="x" size={14} />}
						placeholder={text("log.platform.placeholder")}
						onChange={(platform) => props.onChange({ platform })}
						suggestions={uniqueIgnoringCase([
							...context.releasePlatforms,
							...rememberedSuggestions(remembered("platform"), context.platforms),
						])}
					/>
				)}
			</Field>
		),
		consumedOn: (
			<Field
				optional
				key="consumedOn"
				label={storefront ? text("log.storefront.label") : text("log.source.label", { verb })}
			>
				{(control) => (
					<TagInput
						{...control}
						values={draft.consumedOn}
						maxItems={CONSUMED_ON_SOURCES_LIMIT}
						maxLength={ACTIVITY_DETAIL_TEXT_LIMIT}
						removeIcon={<AppIcon name="x" size={14} />}
						onChange={(consumedOn) => props.onChange({ consumedOn })}
						suggestions={rememberedSuggestions(remembered("consumedOn"), context.consumedOn)}
						placeholder={
							storefront ? text("log.storefront.placeholder") : text("log.source.placeholder")
						}
					/>
				)}
			</Field>
		),
		completionExtent: (
			<div key="completionExtent" className="flex flex-col gap-2">
				<span className="text-[13px] font-medium text-text">
					{text("property.completion-extent")}
				</span>
				<ChipRadioGroup
					overflow="wrap"
					label={text("property.completion-extent")}
					value={draft.completionExtent ?? UNRECORDED}
					options={[
						{ value: UNRECORDED, label: text("log.completion-extent.unrecorded") },
						...completionExtentChoices(copy),
					]}
					onChange={(value) =>
						props.onChange({
							completionExtent: completionExtentChoices(copy).find(
								(choice) => choice.value === value,
							)?.value,
						})
					}
				/>
			</div>
		),
	};
	const visible =
		props.showAll === true ? ordered : ordered.filter((key) => prominent.includes(key));
	const hidden = ordered.filter((key) => !visible.includes(key));
	return (
		<>
			{visible.map((key) => fields[key])}
			{hidden.length === 0 ? null : (
				<div className="flex flex-col gap-3">
					<Button
						variant="link"
						className="self-start"
						aria-expanded={details}
						onClick={() => setDetails(!details)}
					>
						{details ? text("log.details-hide") : text("log.details-show")}
					</Button>
					{details ? hidden.map((key) => fields[key]) : null}
				</div>
			)}
		</>
	);
}
