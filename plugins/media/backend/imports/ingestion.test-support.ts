import type { LifecycleCommand } from "@ryot-io/contract/modules/automations/lifecycle";
import {
	AutomationExecutionId,
	ImportRunId,
	IntegrationId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import {
	defineSandboxTestHost,
	installSandboxTestFilesystem,
} from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import {
	type MediaSourceInput,
	type MediaSourceOutput,
	MediaSourceRecord,
} from "./collection-schemas";
import reader from "./read-batch.sandbox";

export const readBatchHost = defineSandboxTestHost(reader.manifest, {});
export const resetMediaFilesystem = () => installSandboxTestFilesystem(undefined);
export const mediaImportTestCommand = (integrationId?: string): LifecycleCommand => ({
	itemIdentity: "run",
	accountUserId: UserId.make("user"),
	occurredAt: "2026-01-01T00:00:00.000Z",
	causation: {
		depth: 0,
		parentRunId: null,
		lane: "background",
		parentTriggerId: null,
		importRunId: ImportRunId.make("run"),
		executionId: AutomationExecutionId.make("execution"),
		rootExecutionId: AutomationExecutionId.make("execution"),
		...(integrationId
			? {
					source: "integration" as const,
					integrationId: IntegrationId.make(integrationId),
					initiator: { kind: "integration" as const, id: IntegrationId.make(integrationId) },
				}
			: {
					source: "import" as const,
					initiator: { kind: "user" as const, id: UserId.make("user") },
				}),
	},
});
export const mediaStageInput = (fields: Partial<MediaSourceInput> = {}): MediaSourceInput => ({
	offset: 0,
	header: "",
	fileIndex: 0,
	itemIndex: 0,
	settings: {},
	action: "collect",
	importedAt: "2026-01-01T00:00:00.000Z",
	...fields,
});
export const mediaFilesystem = (sources: Record<string, Uint8Array>, artifact?: Uint8Array) => {
	const files = new Map(Object.entries(sources));
	const scratch = new Map<string, Uint8Array>();
	const reads: Array<{ key: string; offset: number; length: number }> = [];
	installSandboxTestFilesystem({
		readNamedArtifact: () => Promise.reject(new Error("Whole named artifact reads are forbidden")),
		readArtifact: () =>
			artifact
				? Promise.resolve(artifact)
				: Promise.reject(new Error("Whole artifact reads are forbidden")),
		writeScratchChunks: (chunks: ReadonlyArray<{ name: string; contents: Uint8Array }>) => {
			if (chunks.reduce((sum, chunk) => sum + chunk.contents.length, 0) > 5 * 1024 * 1024) {
				return Promise.reject(new Error("Scratch limit exceeded"));
			}
			for (const chunk of chunks) {
				scratch.set(chunk.name, chunk.contents.slice());
			}
			return Promise.resolve();
		},
		readArtifactRange: (offset: number, length: number, key = "") => {
			if (length < 1 || length > 1024 * 1024) {
				return Promise.reject(new Error("Invalid bounded range"));
			}
			const bytes = files.get(key);
			if (!bytes) {
				return Promise.reject(new Error(`Missing artifact ${key}`));
			}
			reads.push({ key, offset, length });
			return Promise.resolve({ size: bytes.length, bytes: bytes.slice(offset, offset + length) });
		},
	});
	const records = Effect.fn(function* () {
		const text = new TextDecoder().decode(scratch.get("records.jsonl"));
		return yield* Effect.forEach(text.split("\n").filter(Boolean), (line) =>
			Schema.decodeEffect(Schema.fromJsonString(MediaSourceRecord))(line),
		);
	});
	return { files, reads, scratch, records };
};

/** Every record a source's collector writes for one file, window after window. */
export const collectMediaWindows = <Failure>(
	source: {
		readonly run: (
			input: MediaSourceInput,
		) => Effect.Effect<{ readonly output: typeof MediaSourceOutput.Type }, Failure>;
	},
	fs: ReturnType<typeof mediaFilesystem>,
	fields: Partial<MediaSourceInput>,
) =>
	Effect.gen(function* () {
		const records: MediaSourceRecord[] = [];
		const input = mediaStageInput(fields);
		for (;;) {
			const { output } = yield* source.run(input);
			records.push(...(yield* fs.records()));
			if (output.done) {
				return records;
			}
			if (output.carryFile) {
				fs.files.set("carry", fs.scratch.get(output.carryFile) ?? new Uint8Array());
			}
			Object.assign(input, {
				offset: output.offset,
				header: output.header,
				itemIndex: output.itemIndex,
				ingestionArtifacts: { runId: "run", captures: output.carryFile ? { carry: "carry" } : {} },
			});
		}
	});
