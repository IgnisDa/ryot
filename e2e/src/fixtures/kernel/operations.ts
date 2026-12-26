import type { ContractPayload } from "@ryot-io/contract/client";
import { type PluginPackageId, pluginPackageSegments } from "@ryot-io/contract/schema/brands";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { invokeOperationContract, type OperationContract } from "@ryot-io/plugin-kit/operations";
import { Effect, Schema } from "effect";

import type { Client } from "./auth";

export type OperationInput<Contract extends { readonly input: { readonly Type: unknown } }> =
	Contract["input"]["Type"];

export type OperationEncodedInput<
	Contract extends { readonly input: { readonly Encoded: unknown } },
> = Contract["input"]["Encoded"];

const operationResponse =
	(client: Client, idempotencyKey?: string) =>
	(
		request: Pick<ContractPayload<"plugins", "invoke">, "payload"> & {
			readonly operationSlug: string;
			readonly packageId: PluginPackageId;
		},
	) =>
		client.call((contract) =>
			contract.plugins.invoke({
				params: {
					...pluginPackageSegments(request.packageId),
					operationSlug: request.operationSlug,
				},
				payload: {
					payload: request.payload,
					...(idempotencyKey === undefined
						? {}
						: { idempotencyKey, submittedAt: IsoUtcString.make(new Date().toISOString()) }),
				},
			}),
		);

const operationTransport =
	(client: Client, idempotencyKey?: string) =>
	(request: Parameters<ReturnType<typeof operationResponse>>[0]) =>
		operationResponse(client, idempotencyKey)(request).pipe(Effect.map(({ result }) => result));

export const invokeOperation = <
	Input extends Schema.Codec<unknown, JsonValue>,
	Output extends Schema.Codec<unknown, unknown>,
>(
	client: Client,
	contract: OperationContract<Input, Output>,
	input: NoInfer<Input["Type"]>,
	options?: Pick<ContractPayload<"plugins", "invoke">, "idempotencyKey">,
) => invokeOperationContract(contract, input, operationTransport(client, options?.idempotencyKey));

export const invokeEncodedCommittingOperation = <
	Input extends Schema.Codec<unknown, JsonValue>,
	Output extends Schema.Codec<unknown, unknown>,
>(
	client: Client,
	contract: OperationContract<Input, Output>,
	payload: NoInfer<Input["Encoded"]>,
	options?: Pick<ContractPayload<"plugins", "invoke">, "idempotencyKey">,
) =>
	operationResponse(
		client,
		options?.idempotencyKey,
	)({ payload, packageId: contract.packageId, operationSlug: contract.operationSlug }).pipe(
		Effect.flatMap(({ result, committed }) =>
			Schema.decodeEffect(contract.output)(result).pipe(
				Effect.map((output) => ({ output, committed })),
			),
		),
	);

export const invokeCommittingOperation = <
	Input extends Schema.Codec<unknown, JsonValue>,
	Output extends Schema.Codec<unknown, unknown>,
>(
	client: Client,
	contract: OperationContract<Input, Output>,
	input: NoInfer<Input["Type"]>,
	options?: Pick<ContractPayload<"plugins", "invoke">, "idempotencyKey">,
) =>
	Schema.encodeEffect(contract.input)(input).pipe(
		Effect.flatMap((payload) =>
			invokeEncodedCommittingOperation(client, contract, payload, options),
		),
	);

export const invokeEncodedOperation = <
	Input extends Schema.Codec<unknown, JsonValue>,
	Output extends Schema.Codec<unknown, unknown>,
>(
	client: Client,
	contract: OperationContract<Input, Output>,
	payload: NoInfer<Input["Encoded"]>,
	options?: Pick<ContractPayload<"plugins", "invoke">, "idempotencyKey">,
) =>
	operationTransport(
		client,
		options?.idempotencyKey,
	)({ payload, packageId: contract.packageId, operationSlug: contract.operationSlug }).pipe(
		Effect.flatMap(Schema.decodeUnknownEffect(contract.output)),
	);
