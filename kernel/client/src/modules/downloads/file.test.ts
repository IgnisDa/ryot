import { describe, expect } from "bun:test";

import type { DownloadFileOptions } from "@capacitor/file-transfer";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { SecureRandom } from "effect/crypto";

import {
	FileDownloadError,
	type FileDownloadRequest,
	makeNativeFileDownload,
} from "#/modules/downloads/file";

type NativeCalls = {
	readonly shared: Array<string>;
	readonly created: Array<string>;
	readonly removed: Array<string>;
	readonly sequence: Array<string>;
	readonly uriPaths: Array<string>;
	readonly transfers: Array<DownloadFileOptions>;
};

const makeCalls = (): NativeCalls => ({
	shared: [],
	created: [],
	removed: [],
	sequence: [],
	uriPaths: [],
	transfers: [],
});

const makePorts = (
	calls: NativeCalls,
	overrides: Partial<Parameters<typeof makeNativeFileDownload>[1]> = {},
) => ({
	write: (uri: string, source: Blob) => {
		calls.sequence.push("write");
		return overrides.write?.(uri, source) ?? Effect.void;
	},
	share: (uri: string) => {
		calls.sequence.push("share");
		calls.shared.push(uri);
		return overrides.share?.(uri) ?? Effect.void;
	},
	create: (path: string) => {
		calls.sequence.push("create");
		calls.created.push(path);
		return overrides.create?.(path) ?? Effect.void;
	},
	remove: (path: string) => {
		calls.sequence.push("remove");
		calls.removed.push(path);
		return overrides.remove?.(path) ?? Effect.void;
	},
	uri: (path: string) => {
		calls.sequence.push("uri");
		calls.uriPaths.push(path);
		return overrides.uri?.(path) ?? Effect.succeed(`native://${path}`);
	},
	transfer: (options: DownloadFileOptions) => {
		calls.sequence.push("transfer");
		calls.transfers.push(options);
		return overrides.transfer?.(options) ?? Effect.void;
	},
});

const random = SecureRandom.make((size) => new Uint8Array(size));

const request = {
	fileName: "server.log",
	url: "https://logs.example/server.log",
} satisfies FileDownloadRequest;

describe("native file downloads", () => {
	it.live(
		"removes a generated file without sharing when access is revoked during the write",
		() =>
			Effect.gen(function* () {
				const calls = makeCalls();
				let allowed = true;
				const download = makeNativeFileDownload(
					random,
					makePorts(calls, {
						write: () =>
							Effect.sync(() => {
								allowed = false;
							}),
					}),
				);
				const error = yield* Effect.flip(
					download({ fileName: "report.txt", source: new Blob(["report"]) }, () => allowed),
				);
				expect(error.denied).toBe(true);
				expect(calls.shared).toEqual([]);
				expect(calls.removed).toEqual(calls.created);
			}),
		testTimeout,
	);

	it.live(
		"writes a generated file before sharing it and removes its temporary directory",
		() =>
			Effect.gen(function* () {
				const calls = makeCalls();
				const source = new Blob(["generated PNG"], { type: "image/png" });
				const writes: { uri: string; source: Blob }[] = [];
				yield* makeNativeFileDownload(
					random,
					makePorts(calls, {
						write: (uri, payload) =>
							Effect.sync(() => {
								writes.push({ uri, source: payload });
							}),
					}),
				)({ source, fileName: "report.png" });
				expect(calls.sequence).toEqual(["create", "uri", "write", "share", "remove"]);
				expect(writes).toEqual([{ source, uri: `native://${calls.created[0]}/report.png` }]);
				expect(calls.transfers).toEqual([]);
				expect(calls.removed).toEqual(calls.created);
			}),
		testTimeout,
	);

	it.live(
		"cleans up a failed generated-file write without sharing",
		() =>
			Effect.gen(function* () {
				const calls = makeCalls();
				const result = yield* Effect.exit(
					makeNativeFileDownload(
						random,
						makePorts(calls, {
							write: () => Effect.fail(new FileDownloadError({ cause: "disk full" })),
						}),
					)({ fileName: "report.png", source: new Blob(["PNG"]) }),
				);
				expect(Exit.isFailure(result)).toBe(true);
				expect(calls.sequence).toEqual(["create", "uri", "write", "remove"]);
				expect(calls.shared).toEqual([]);
				expect(calls.removed).toEqual(calls.created);
			}),
		testTimeout,
	);

	it.live(
		"creates, transfers, shares, and removes a temporary file in order",
		() =>
			Effect.gen(function* () {
				const calls = makeCalls();
				yield* makeNativeFileDownload(random, makePorts(calls))(request);

				expect(calls.sequence).toEqual(["create", "uri", "transfer", "share", "remove"]);
				expect(calls.created).toHaveLength(1);
				const [directory] = calls.created;
				expect(directory).toMatch(/^ryot-download-/);
				expect(calls.uriPaths).toEqual([`${directory}/server.log`]);
				expect(calls.transfers).toEqual([
					{ url: request.url, disableRedirects: true, path: `native://${directory}/server.log` },
				]);
				expect(calls.shared).toEqual([`native://${directory}/server.log`]);
				expect(calls.removed).toEqual([directory]);
			}),
		testTimeout,
	);

	it.live(
		"sanitizes slashes without changing the file name",
		() =>
			Effect.gen(function* () {
				const calls = makeCalls();
				yield* makeNativeFileDownload(
					random,
					makePorts(calls),
				)({ ...request, fileName: "logs\\rotated/server.log" });

				const [directory] = calls.created;
				expect(calls.uriPaths).toEqual([`${directory}/logs_rotated_server.log`]);
				expect(calls.transfers[0]?.path).toBe(`native://${directory}/logs_rotated_server.log`);
			}),
		testTimeout,
	);

	it.live(
		"cleans up after a transfer failure without sharing",
		() =>
			Effect.gen(function* () {
				const calls = makeCalls();
				const failure = new FileDownloadError({ cause: "transfer failed" });
				const result = yield* Effect.exit(
					makeNativeFileDownload(
						random,
						makePorts(calls, { transfer: () => Effect.fail(failure) }),
					)(request),
				);

				expect(Exit.isFailure(result)).toBe(true);
				expect(calls.sequence).toEqual(["create", "uri", "transfer", "remove"]);
				expect(calls.shared).toEqual([]);
				expect(calls.removed).toEqual(calls.created);
			}),
		testTimeout,
	);

	it.live(
		"cleans up after a URI failure",
		() =>
			Effect.gen(function* () {
				const calls = makeCalls();
				const result = yield* Effect.exit(
					makeNativeFileDownload(
						random,
						makePorts(calls, {
							uri: () => Effect.fail(new FileDownloadError({ cause: "URI failed" })),
						}),
					)(request),
				);

				expect(Exit.isFailure(result)).toBe(true);
				expect(calls.sequence).toEqual(["create", "uri", "remove"]);
				expect(calls.removed).toEqual(calls.created);
			}),
		testTimeout,
	);

	it.live(
		"cleans up after a share failure",
		() =>
			Effect.gen(function* () {
				const calls = makeCalls();
				const result = yield* Effect.exit(
					makeNativeFileDownload(
						random,
						makePorts(calls, {
							share: () => Effect.fail(new FileDownloadError({ cause: "share failed" })),
						}),
					)(request),
				);

				expect(Exit.isFailure(result)).toBe(true);
				expect(calls.sequence).toEqual(["create", "uri", "transfer", "share", "remove"]);
				expect(calls.removed).toEqual(calls.created);
			}),
		testTimeout,
	);

	it.live(
		"treats a dismissed share sheet as cancellation and cleans up",
		() =>
			Effect.gen(function* () {
				const calls = makeCalls();
				yield* makeNativeFileDownload(
					random,
					makePorts(calls, {
						share: () =>
							Effect.fail(new FileDownloadError({ cause: { message: "Share canceled" } })),
					}),
				)(request);
				expect(calls.sequence).toEqual(["create", "uri", "transfer", "share", "remove"]);
				expect(calls.removed).toEqual(calls.created);
			}),
		testTimeout,
	);

	it.live(
		"does not remove a directory when creation fails",
		() =>
			Effect.gen(function* () {
				const calls = makeCalls();
				const result = yield* Effect.exit(
					makeNativeFileDownload(
						random,
						makePorts(calls, {
							create: () => Effect.fail(new FileDownloadError({ cause: "create failed" })),
						}),
					)(request),
				);

				expect(Exit.isFailure(result)).toBe(true);
				expect(calls.sequence).toEqual(["create"]);
				expect(calls.removed).toEqual([]);
			}),
		testTimeout,
	);

	it.live(
		"waits for a pending native transfer before cleanup after interruption",
		() =>
			Effect.gen(function* () {
				const calls = makeCalls();
				const started = yield* Deferred.make<void>();
				const release = yield* Deferred.make<void>();
				const download = makeNativeFileDownload(
					random,
					makePorts(calls, {
						transfer: () =>
							Effect.gen(function* () {
								yield* Deferred.succeed(started, undefined);
								yield* Deferred.await(release);
							}),
					}),
				);
				const pending = yield* Effect.forkChild(download(request), { startImmediately: true });
				yield* Deferred.await(started);
				const interruption = yield* Effect.forkChild(Fiber.interrupt(pending), {
					startImmediately: true,
				});

				expect(calls.sequence).toEqual(["create", "uri", "transfer"]);
				expect(calls.removed).toEqual([]);
				yield* Deferred.succeed(release, undefined);
				yield* Fiber.join(interruption);

				expect(calls.sequence).toEqual(["create", "uri", "transfer", "remove"]);
				expect(calls.shared).toEqual([]);
				expect(calls.removed).toEqual(calls.created);
			}),
		testTimeout,
	);
});
