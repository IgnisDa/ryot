import { Avatar, Style } from "@dicebear/core";
import bigEars from "@dicebear/styles/big-ears.json" with { type: "json" };
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

const avatarBackgroundColors = [
	"#ff2e63",
	"#00c2a8",
	"#ffb300",
	"#3d5afe",
	"#8e24aa",
	"#00e676",
] as const;

const drawAvatar = (seed: string) =>
	new Avatar(new Style(bigEars), { seed, backgroundColor: avatarBackgroundColors }).toString();

export const AvatarsRoutesLive = HttpApiBuilder.group(RyotHttpApi, "avatars", (handlers) =>
	handlers.handleRaw("image", ({ params }) =>
		Effect.sync(() =>
			HttpServerResponse.text(drawAvatar(params.seed), {
				contentType: "image/svg+xml",
				headers: {
					"x-content-type-options": "nosniff",
					"cross-origin-resource-policy": "cross-origin",
					"cache-control": "public, max-age=31536000, immutable",
				},
			}),
		),
	),
);
