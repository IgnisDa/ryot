import type { Text } from "@ryot-io/plugin-client-sdk/react";
import { paginationItems, useRyotInfiniteQuery } from "@ryot-io/plugin-client-sdk/react";
import { nextPageCursor } from "@ryot-io/plugin-kit/ryotql";
import { Field, LoadMoreButton, RadioGroup, Select, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import clsx from "clsx";
import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";

import { useMediaMessages } from "../messages";
import { podcastEpisodesQuery } from "../podcast/episodes-query";
import { type ActivityEpisode, episodeCode, seasonLabel } from "./activity-log/episodes";
import { activityLogSeasonsQuery, showSeasonChoicesQuery } from "./activity-log/queries";

export type EpisodePager = {
	readonly isError: boolean;
	readonly retry: () => void;
	readonly isPending: boolean;
	readonly hasNextPage: boolean;
	readonly fetchNextPage: () => void;
	readonly isFetchingNextPage: boolean;
	readonly choices: readonly ActivityEpisode[];
};

const FIRST_PAGE: null | string = null;

export function PodcastEpisodes(props: {
	readonly entityId: string;
	readonly children: (pager: EpisodePager) => ReactNode;
}) {
	const query = useRyotInfiniteQuery(
		podcastEpisodesQuery,
		{ entityId: props.entityId, containerId: props.entityId },
		{
			initialPageParam: FIRST_PAGE,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, after) => ({ ...input, after }),
		},
	);
	const choices = paginationItems(
		query.pages,
		(page) => page.items,
		(item) => item.id,
	).map((item) => ({
		id: item.id,
		name: item.name,
		state: item.state,
		seasonNumber: null,
		runtime: item.runtime,
		position: item.position,
		episodeNumber: item.episodeNumber,
		progressPercent: item.progressPercent,
	}));
	return props.children({
		choices,
		retry: query.retry,
		isError: query.isError,
		isPending: query.isPending,
		hasNextPage: query.hasNextPage,
		fetchNextPage: query.fetchNextPage,
		isFetchingNextPage: query.isFetchingNextPage,
	});
}

export function ShowEpisodes(props: {
	readonly entityId: string;
	readonly seasonNumber: number;
	readonly children: (pager: EpisodePager) => ReactNode;
}) {
	const query = useRyotInfiniteQuery(
		showSeasonChoicesQuery,
		{ showEntityId: props.entityId, seasonNumber: props.seasonNumber },
		{
			initialPageParam: FIRST_PAGE,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, after) => ({ ...input, after }),
		},
	);
	const choices = paginationItems(
		query.pages,
		(page) => page.items,
		(item) => item.id,
	).map((item) => ({
		id: item.id,
		name: item.name,
		state: item.state,
		runtime: item.runtime,
		position: item.position,
		seasonNumber: props.seasonNumber,
		episodeNumber: item.episodeNumber,
		progressPercent: item.progressPercent,
	}));
	return props.children({
		choices,
		retry: query.retry,
		isError: query.isError,
		isPending: query.isPending,
		hasNextPage: query.hasNextPage,
		fetchNextPage: query.fetchNextPage,
		isFetchingNextPage: query.isFetchingNextPage,
	});
}

export function EpisodeChoice(props: {
	readonly entityId: string;
	readonly emptyMessage: Text;
	readonly family: "show" | "podcast";
	readonly selectedId: string | undefined;
	readonly seasonNumber: number | undefined;
	readonly onSelect: (episodeId: string) => void;
	readonly onSeason: (season: { readonly id: string; readonly seasonNumber: number }) => void;
}) {
	const list = (pager: EpisodePager) => (
		<EpisodeList
			pager={pager}
			family={props.family}
			onSelect={props.onSelect}
			selectedId={props.selectedId}
			emptyMessage={props.emptyMessage}
		/>
	);
	if (props.family === "podcast") {
		return <PodcastEpisodes entityId={props.entityId}>{list}</PodcastEpisodes>;
	}
	return (
		<div className="flex flex-col gap-3">
			<ActivitySeasonSelector
				entityId={props.entityId}
				onSeason={props.onSeason}
				seasonNumber={props.seasonNumber}
			/>
			{props.seasonNumber === undefined ? null : (
				<ShowEpisodes entityId={props.entityId} seasonNumber={props.seasonNumber}>
					{list}
				</ShowEpisodes>
			)}
		</div>
	);
}

export function ActivitySeasonSelector(props: {
	readonly entityId: string;
	readonly seasonNumber: number | undefined;
	readonly onSeason: (season: { readonly id: string; readonly seasonNumber: number }) => void;
}) {
	const text = useMediaMessages();
	const query = useRyotInfiniteQuery(
		activityLogSeasonsQuery,
		{ entityId: props.entityId },
		{
			initialPageParam: FIRST_PAGE,
			getNextPageParam: nextPageCursor,
			getPageInput: (input, after) => ({ ...input, after }),
		},
	);
	const seasons = paginationItems(
		query.pages,
		(page) => page.items,
		(season) => season.id,
	);
	const choices = seasons.map((season) => ({
		value: String(season.seasonNumber),
		label: seasonLabel(text, season.seasonNumber),
	}));
	if (
		props.seasonNumber !== undefined &&
		!seasons.some((season) => season.seasonNumber === props.seasonNumber)
	) {
		choices.push({
			value: String(props.seasonNumber),
			label: seasonLabel(text, props.seasonNumber),
		});
	}
	return (
		<div className="flex flex-col gap-2">
			<Field label={text("episodes.season")}>
				{(control) => (
					<Select
						id={control.id}
						choices={choices}
						label={text("episodes.season")}
						value={String(props.seasonNumber ?? "")}
						onChange={(value) => {
							const season = seasons.find((candidate) => candidate.seasonNumber === Number(value));
							if (season !== undefined) {
								props.onSeason(season);
							}
						}}
					/>
				)}
			</Field>
			{query.isPending ? (
				<StatusMessage tone="pending">{text("episodes.seasons-loading")}</StatusMessage>
			) : null}
			{query.isError ? (
				<StatusMessage
					tone="error"
					action={{ onClick: query.retry, label: text("common.action.try-again") }}
				>
					{text("episodes.seasons-failed")}
				</StatusMessage>
			) : null}
			{query.hasNextPage ? (
				<LoadMoreButton
					disabled={query.isFetching}
					onClick={query.fetchNextPage}
					label={text("episodes.seasons-load-more")}
					isFetchingNextPage={query.isFetchingNextPage}
				/>
			) : null}
		</div>
	);
}

const useSelectedInView = (list: RefObject<null | HTMLElement>, firstId: string | undefined) => {
	useLayoutEffect(() => {
		const option = firstId === undefined ? null : list.current?.querySelector("[data-checked]");
		const scroller = option?.closest<HTMLElement>("[role=radiogroup]");
		if (option && scroller) {
			const box = option.getBoundingClientRect();
			const view = scroller.getBoundingClientRect();
			scroller.scrollTop += box.top - view.top - (view.height - box.height) / 2;
		}
	}, [list, firstId]);
};

export function EpisodeList(props: {
	readonly emptyMessage: Text;
	readonly pager: EpisodePager;
	readonly family: "show" | "podcast";
	readonly selectedId: string | undefined;
	readonly onSelect: (id: string) => void;
	readonly stateLabel?: (episode: ActivityEpisode) => string | undefined;
}) {
	const { pager, family } = props;
	const text = useMediaMessages();
	const list = useRef<HTMLDivElement>(null);
	useSelectedInView(list, pager.choices[0]?.id);
	if (pager.isError && pager.choices.length === 0) {
		return (
			<StatusMessage
				tone="error"
				action={{ onClick: pager.retry, label: text("common.action.try-again") }}
			>
				{text("episodes.load-failed")}
			</StatusMessage>
		);
	}
	if (pager.isPending) {
		return <StatusMessage tone="pending">{text("episodes.loading")}</StatusMessage>;
	}
	if (pager.choices.length === 0) {
		return <p className="text-text-muted">{props.emptyMessage}</p>;
	}
	return (
		<div ref={list} className="flex flex-col gap-2">
			<RadioGroup
				value={props.selectedId}
				onChange={props.onSelect}
				label={text("property.episode")}
				className="max-h-56 overflow-y-auto rounded-md border border-border"
				options={pager.choices.map((episode) => {
					const state = props.stateLabel?.(episode);
					return {
						state,
						episode,
						value: episode.id,
						label:
							state === undefined
								? episodeCode(text, { family }, episode)
								: text("episodes.choice-with-state", {
										state,
										code: episodeCode(text, { family }, episode),
									}),
					};
				})}
				renderOption={(option, selected) => ({
					className: clsx(
						"flex min-h-11 w-full items-center justify-between gap-3 border-t border-border px-3 text-left first:border-t-0",
						selected ? "bg-brand-soft" : "hover:bg-hover",
					),
					content: (
						<>
							<span className="min-w-0 flex-1 truncate">
								<span className="font-medium text-text">
									{episodeCode(text, { family }, option.episode)}
								</span>
								{option.episode.name === "" ? null : (
									<span className="text-text-muted">
										{text("episodes.name-suffix", { name: option.episode.name })}
									</span>
								)}
							</span>
							{option.state === undefined ? null : (
								<span className="shrink-0 text-label text-text-muted">{option.state}</span>
							)}
						</>
					),
				})}
			/>
			{pager.hasNextPage ? (
				<LoadMoreButton
					onClick={pager.fetchNextPage}
					disabled={pager.isFetchingNextPage}
					isFetchingNextPage={pager.isFetchingNextPage}
				/>
			) : null}
		</div>
	);
}
