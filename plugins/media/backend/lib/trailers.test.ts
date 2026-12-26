import { expect, test } from "bun:test";

import { youtubeIdFromUrl } from "./trailers";

test.each([
	["https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3", "dQw4w9WgXcQ"],
	["https://youtu.be/dQw4w9WgXcQ?si=abc", "dQw4w9WgXcQ"],
	["https://m.youtube.com/embed/dQw4w9WgXcQ", "dQw4w9WgXcQ"],
	["https://vimeo.com/12345", null],
	["not a link", null],
])("reads the video of %s", (url, id) => {
	expect(youtubeIdFromUrl(url)).toBe(id);
});
