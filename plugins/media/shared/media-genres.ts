import { nameCatalog } from "./name-catalog";

export const mediaGenreProviderSlug = "genre.media-catalog";

const genres = nameCatalog({
	aliases: [
		["role-playing", "rpg"],
		["sci-fi", "science fiction"],
		["sci fi", "science fiction"],
		["non-fiction", "nonfiction"],
		["non fiction", "nonfiction"],
		["role-playing (rpg)", "rpg"],
		["science-fiction", "science fiction"],
	],
	names: [
		"Action",
		"Adventure",
		"Animation",
		"Biography",
		"Children",
		"Comedy",
		"Crime",
		"Documentary",
		"Drama",
		"Family",
		"Fantasy",
		"Fiction",
		"History",
		"Horror",
		"Mystery",
		"Nonfiction",
		"Romance",
		"Science Fiction",
		"Thriller",
		"War",
		"Western",
		"Music",
		"Musical",
		"Sport",
		"Technology",
		"News",
		"Education",
		"Business",
		"Health",
		"Religion",
		"Science",
		"Society & Culture",
		"Arts",
		"True Crime",
		"Rock",
		"Pop",
		"Jazz",
		"Classical",
		"Electronic",
		"Hip-Hop",
		"Metal",
		"Folk",
		"Country",
		"Blues",
		"Reggae",
		"RPG",
		"Strategy",
		"Simulation",
		"Puzzle",
		"Platform",
		"Shooter",
		"Racing",
		"Visual Novel",
		"Slice of Life",
		"Supernatural",
		"Psychological",
	],
});

export const mediaGenre = (value: string) => {
	const genre = genres.resolve(value);
	return genre === null
		? null
		: {
				externalId: genre.key,
				name: genre.name ?? genre.key.replaceAll(/(^|\s)(\p{L})/gu, (match) => match.toUpperCase()),
			};
};

export const mediaGenreCatalog = genres.entries.map(({ key, name }) => ({ name, externalId: key }));

export const recognizedMediaGenres = (values: readonly string[]) =>
	values.flatMap((value) => {
		const name = genres.resolve(value)?.name;
		return name === undefined ? [] : [name];
	});
