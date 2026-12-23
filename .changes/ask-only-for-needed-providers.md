---
kind: fix
---

Imports and integrations ask only for the providers they use. YouTube, Goodreads, StoryGraph, AniList, Audiobookshelf and Komga no longer need TMDB, and Jellyfin playback needs only the metadata provider you choose. Spotify, Hardcover, IGDB, Grouvee and MyAnimeList imports tell you when their own provider isn't set up instead of failing on every title.
