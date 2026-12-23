import rootPackage from "../../../package.json" with { type: "json" };

export const bunVersion = rootPackage.packageManager.slice("bun@".length);
const rust = await Bun.file(
	new URL("../../../kernel/sandbox/native/rust-toolchain.toml", import.meta.url),
).text();
const channel = /^channel = "([^"]+)"/m.exec(rust)?.[1];
if (!channel) {
	throw new Error("Pin the Rust channel in kernel/sandbox/native/rust-toolchain.toml.");
}
export const rustVersion = channel;
