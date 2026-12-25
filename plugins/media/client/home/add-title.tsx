import { usePluginIdentity, useRyot, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntitySchemaSlug } from "@ryot-io/plugin-kit/schema";
import { Button, MenuButton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";

import {
	builtinMediaEntitySchemaSlugs,
	mediaTitleLibraryMembership,
} from "../../shared/media-schema-slugs";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { type MediaText, useMediaMessageBuilder, useMediaMessages } from "../messages";

const schemaLabel = (text: MediaText, slug: (typeof builtinMediaEntitySchemaSlugs)[number]) => {
	const names = {
		book: text("entity-schema.book.name"),
		show: text("entity-schema.show.name"),
		anime: text("entity-schema.anime.name"),
		movie: text("entity-schema.movie.name"),
		manga: text("entity-schema.manga.name"),
		music: text("entity-schema.music.name"),
		video: text("entity-schema.video.name"),
		podcast: text("entity-schema.podcast.name"),
		audiobook: text("entity-schema.audiobook.name"),
		"comic-book": text("entity-schema.comic-book.name"),
		"video-game": text("entity-schema.video-game.name"),
		"visual-novel": text("entity-schema.visual-novel.name"),
	};
	return names[slug];
};

export function AddTitleMenu(props: { readonly variant: "icon" | "button" }) {
	const identity = usePluginIdentity(PLUGIN_PACKAGE_ID);
	const client = useRyot();
	const schedule = useRyotSchedule();
	const text = useMediaMessages();
	const message = useMediaMessageBuilder();
	const titleLibrary = (slug: string) => {
		const { entryActions, relationshipSlug, librarySchemaSlug } = mediaTitleLibraryMembership(slug);
		return {
			relationshipSlug,
			librarySchemaSlug,
			entryActions: entryActions.map(({ icon, label, eventSchemaSlug }) => ({
				icon,
				eventSchemaSlug,
				label: message(label.key),
			})),
		};
	};
	return (
		<MenuButton
			label={text("home.add-title")}
			icon={<AppIcon size="lg" name="plus" />}
			{...(props.variant === "icon"
				? {}
				: {
						triggerElement: (
							<Button variant="secondary">
								<AppIcon name="plus" />
								{text("home.add-title")}
							</Button>
						),
					})}
			items={builtinMediaEntitySchemaSlugs.map((slug) => ({
				key: slug,
				label: schemaLabel(text, slug),
				onSelect: () =>
					schedule.run(
						client.screens
							.pickEntity({
								library: titleLibrary(slug),
								schema: {
									slug: EntitySchemaSlug.make(slug),
									owner: { kind: "plugin", pluginId: identity.pluginId },
								},
							})
							.pipe(Effect.ignore),
						() => undefined,
					),
			}))}
		/>
	);
}
