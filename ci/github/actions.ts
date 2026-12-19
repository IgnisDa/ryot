import { Schema } from "effect";

export function required(key: string) {
	const value = process.env[key];
	if (!value) {
		throw new Error("Missing " + key);
	}
	return value;
}
export function command(...args: [string, ...string[]]) {
	const result = Bun.spawnSync(args);
	if (!result.success) {
		throw new Error(result.stderr.toString() || args[0] + " failed");
	}
	return result.stdout.toString();
}
export function output(values: Record<string, string | number | boolean>) {
	for (const [key, value] of Object.entries(values)) {
		if (/[\r\n]/.test(String(value))) {
			throw new Error("Invalid output " + key);
		}
		console.log(key + "=" + value);
	}
}
export function api<T>(path: string, schema: Schema.Schema<T>) {
	const value: unknown = JSON.parse(
		command("gh", "api", "repos/" + required("GITHUB_REPOSITORY") + path),
	);
	if (!Schema.is(schema)(value)) {
		throw new Error("Invalid response for " + path);
	}
	return value;
}
