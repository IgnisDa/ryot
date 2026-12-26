import { SandboxRunError, toSandboxRunError } from "@ryot-io/contract/errors";
import { providerTranslateResultSchema } from "@ryot-io/plugin-backend-sdk/provider";
import { DateTime, Effect, Schema } from "effect";

import { runEnrichmentRequest } from "#modules/entities/enrichment/request-job";
import { publishEntityUpdated } from "#modules/live-updates/publish";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { CurrentJobLane, type JobContext, registerJobHandler } from "#platform/jobs/worker";

import { TranslationsService } from "./service";
import { EntityTranslationJob, TranslationRequestPayload } from "./translation-request";

const decodeProviderTranslateResult = Schema.decodeUnknownEffect(providerTranslateResultSchema);

const translate = Effect.fn("translateEntity")(function* (
	payload: TranslationRequestPayload,
	attempt: number,
) {
	const translations = yield* TranslationsService;
	const sandbox = yield* ScriptExecutionService;
	const { name, properties } = yield* translations.admitExecution(payload);
	const { pluginRevision } = payload.principal;
	if (!pluginRevision) {
		return yield* new SandboxRunError({
			kind: "missing-artifact",
			message: "Translation plugin pin is unavailable",
		});
	}
	const result = yield* sandbox
		.executeScript({
			pluginRevision,
			lane: yield* CurrentJobLane,
			subject: payload.principal.subject,
			scriptId: payload.principal.scriptId,
			executionId: `${payload.executionId}-sandbox-translate`,
			input: {
				operation: "translate",
				input: {
					name,
					properties,
					language: payload.language,
					externalId: payload.externalId,
					entitySchemaSlug: payload.entitySchemaSlug,
				},
			},
		})
		.pipe(Effect.mapError((error) => toSandboxRunError(error, "infrastructure")));
	if (result.error) {
		return yield* new SandboxRunError({
			kind: result.error.kind,
			message: result.error.message,
			...(result.error.data === undefined ? {} : { data: result.error.data }),
		});
	}
	const translation = yield* decodeProviderTranslateResult(result.value).pipe(
		Effect.mapError(
			(error) =>
				new SandboxRunError({
					kind: "invalid-output",
					message: `Invalid translate result: ${error.message}`,
				}),
		),
	);
	yield* translations.upsert(
		{
			name: translation.name ?? null,
			populatedAt: yield* DateTime.nowAsDate,
			properties: translation.properties ?? null,
		},
		payload,
		attempt,
	);
	return yield* publishEntityUpdated(payload.entityId, "translated", [payload.userId]).pipe(
		Effect.catchCause((cause) => Effect.logWarning("translation publication failed", cause)),
	);
});

export const runEntityTranslationJob = Effect.fn("EntityTranslationJob")(function* (
	{ requestId }: typeof EntityTranslationJob.payload.Type,
	job: JobContext,
) {
	yield* runEnrichmentRequest({
		job,
		requestId,
		run: translate,
		kind: EntityTranslationJob,
		payload: TranslationRequestPayload,
	});
});

export const EntityTranslationJobLive = registerJobHandler(
	EntityTranslationJob,
	runEntityTranslationJob,
);
