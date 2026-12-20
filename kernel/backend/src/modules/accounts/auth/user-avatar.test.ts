import { expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";

import { generateUserAvatar } from "./user-avatar";

const base64Prefix = "data:image/svg+xml;base64,";

const decodeAvatarSvg = (avatar: string) =>
	Buffer.from(avatar.slice(base64Prefix.length), "base64").toString("utf8");

it("returns a base64 data URI so native image loaders can decode it", () => {
	const avatar = generateUserAvatar("user-id");
	expect(avatar.startsWith(base64Prefix)).toBe(true);
	expect(decodeAvatarSvg(avatar).startsWith("<svg")).toBe(true);
});
