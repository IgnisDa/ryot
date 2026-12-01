import { Schema, SchemaGetter } from "@ryot-app/plugin-kit/effect";

import { nameCatalog } from "./name-catalog";
import { ACTIVITY_DETAIL_TEXT_LIMIT } from "./remembered-lists";

const platforms = nameCatalog({
	names: [
		"PC",
		"Mac",
		"Linux",
		"Steam Deck",
		"PlayStation",
		"PlayStation 2",
		"PlayStation 3",
		"PlayStation 4",
		"PlayStation 5",
		"PlayStation Portable",
		"PlayStation Vita",
		"PlayStation VR",
		"PlayStation VR2",
		"Xbox",
		"Xbox 360",
		"Xbox One",
		"Xbox Series X|S",
		"Nintendo Switch",
		"Nintendo Switch 2",
		"Wii",
		"Wii U",
		"Nintendo 3DS",
		"Nintendo DS",
		"Game Boy",
		"Game Boy Color",
		"Game Boy Advance",
		"GameCube",
		"Nintendo 64",
		"SNES",
		"NES",
		"Sega Genesis",
		"Sega Saturn",
		"Dreamcast",
		"iOS",
		"Android",
		"Meta Quest",
		"Web browser",
	],
	aliases: [
		["PC (Microsoft Windows)", "PC"],
		["Windows", "PC"],
		["Windows PC", "PC"],
		["Microsoft Windows", "PC"],
		["macOS", "Mac"],
		["Mac OS", "Mac"],
		["Apple Mac", "Mac"],
		["SteamOS", "Steam Deck"],
		["PS1", "PlayStation"],
		["PSX", "PlayStation"],
		["PS2", "PlayStation 2"],
		["PS3", "PlayStation 3"],
		["PS4", "PlayStation 4"],
		["PS5", "PlayStation 5"],
		["PSP", "PlayStation Portable"],
		["PS Vita", "PlayStation Vita"],
		["PSVR", "PlayStation VR"],
		["PSVR2", "PlayStation VR2"],
		["Xbox Series X", "Xbox Series X|S"],
		["Xbox Series S", "Xbox Series X|S"],
		["Xbox Series X/S", "Xbox Series X|S"],
		["Xbox Series", "Xbox Series X|S"],
		["XB1", "Xbox One"],
		["X360", "Xbox 360"],
		["Switch", "Nintendo Switch"],
		["NS", "Nintendo Switch"],
		["Switch 2", "Nintendo Switch 2"],
		["3DS", "Nintendo 3DS"],
		["New Nintendo 3DS", "Nintendo 3DS"],
		["DS", "Nintendo DS"],
		["GB", "Game Boy"],
		["GBC", "Game Boy Color"],
		["GBA", "Game Boy Advance"],
		["Nintendo GameCube", "GameCube"],
		["N64", "Nintendo 64"],
		["Super Nintendo Entertainment System", "SNES"],
		["Super Nintendo", "SNES"],
		["Nintendo Entertainment System", "NES"],
		["Sega Mega Drive/Genesis", "Sega Genesis"],
		["Sega Mega Drive", "Sega Genesis"],
		["Genesis", "Sega Genesis"],
		["Sega Dreamcast", "Dreamcast"],
		["iPhone", "iOS"],
		["iPad", "iOS"],
		["Oculus Quest", "Meta Quest"],
		["Meta Quest 2", "Meta Quest"],
		["Meta Quest 3", "Meta Quest"],
		["Browser", "Web browser"],
	],
});

/** The catalog name of a platform, or the trimmed text with whitespace collapsed when it is not one. */
export const canonicalGamePlatform = (value: string) => {
	const platform = platforms.resolve(value);
	return platform === null ? null : (platform.name ?? platform.text);
};

/** The catalog name of a platform, or `undefined` when the text names none. */
export const knownGamePlatform = (value: string) => platforms.resolve(value)?.name;

/** A platform name, decoded to its catalog spelling. */
export const GamePlatform = Schema.String.pipe(
	Schema.decodeTo(
		Schema.String.pipe(
			Schema.check(Schema.isMinLength(1)),
			Schema.check(Schema.isMaxLength(ACTIVITY_DETAIL_TEXT_LIMIT)),
		),
		{
			encode: SchemaGetter.transform((value) => value),
			decode: SchemaGetter.transform((value) => canonicalGamePlatform(value) ?? ""),
		},
	),
);
