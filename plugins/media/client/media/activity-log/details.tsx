import {
	useFormatters,
	usePluginIdentity,
	usePluginUserSettings,
} from "@ryot-io/plugin-client-sdk/react";
import {
	buttonClassName,
	ChipRadioGroup,
	Disclosure,
	DisclosurePanel,
	DisclosureTrigger,
	DurationField,
	Field,
	TagInput,
} from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import { type ReactNode, useState } from "react";

import {
	isProminentMediaActivityDetail,
	type MediaActivityDetailKey,
} from "../../../shared/activity-details";
import type { MediaActivityLogContext } from "../../../shared/activity-log-recipes";
import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";
import {
	rememberedDetailSuggestions,
	rememberedListSettingKey,
} from "../../../shared/remembered-lists";
import { useMediaCopy } from "../../messages";
import { completionExtentChoices } from "../activity-details";
import { activityDetailKeys, type ActivityDraft, intentEvent } from "./draft";
import { activityRuntimeHint } from "./labels";

const UNRECORDED = "unrecorded";

/**
 * The detail fields the draft's record declares. Sources and platforms suggest the user's remembered
 * list after this title's and recent history, and platforms first the ones the title was released on.
 */
export function ActivityDetailFields(props: {
	readonly showAll?: true;
	readonly draft: ActivityDraft;
	readonly logger: MediaActivityProfile;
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
	const prominent = (key: MediaActivityDetailKey) =>
		isProminentMediaActivityDetail(context.schemaSlug, intentEvent(draft), key);
	const remembered = (detail: "platform" | "consumedOn") => {
		const key = rememberedListSettingKey(detail, context.schemaSlug);
		return key === undefined ? undefined : settings.data?.[key];
	};
	const { verb } = logger;
	const storefront = keys.includes("platform");
	const fields: Record<MediaActivityDetailKey, ReactNode> = {
		timeSpent: (
			<DurationField
				value={draft}
				key="timeSpent"
				error={props.timeError}
				onChange={props.onChange}
				label={
					draft.intent === "progress"
						? text("log.time-cumulative")
						: text("log.time-spent", { verb })
				}
				hint={
					draft.intent === "progress"
						? text("log.time-cumulative-hint")
						: activityRuntimeHint(text, formatters, context.runtime)
				}
			/>
		),
		platform: (
			<Field optional key="platform" label={text("property.platform")}>
				{(control) => (
					<TagInput
						{...control}
						maxItems={1}
						values={draft.platform}
						placeholder={text("log.platform.placeholder")}
						onChange={(platform) => props.onChange({ platform })}
						suggestions={rememberedDetailSuggestions({
							history: context.platforms,
							catalog: context.releasePlatforms,
							remembered: remembered("platform"),
						})}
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
						onChange={(consumedOn) => props.onChange({ consumedOn })}
						placeholder={
							storefront ? text("log.storefront.placeholder") : text("log.source.placeholder")
						}
						suggestions={rememberedDetailSuggestions({
							history: context.consumedOn,
							remembered: remembered("consumedOn"),
						})}
					/>
				)}
			</Field>
		),
		completionExtent: (
			<div key="completionExtent" className="flex flex-col gap-2">
				<span className="text-label font-medium text-text">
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
	const visible = props.showAll === true ? keys : keys.filter(prominent);
	const hidden = keys.filter((key) => !visible.includes(key));
	return (
		<>
			{visible.map((key) => fields[key])}
			{hidden.length === 0 ? null : (
				<Disclosure open={details} onOpenChange={setDetails} className="flex flex-col gap-3">
					<DisclosureTrigger
						variant="inline"
						className={clsx(buttonClassName("link"), "self-start")}
					>
						{details ? text("log.details-hide") : text("log.details-show")}
					</DisclosureTrigger>
					<DisclosurePanel className="flex flex-col gap-3">
						{hidden.map((key) => fields[key])}
					</DisclosurePanel>
				</Disclosure>
			)}
		</>
	);
}
