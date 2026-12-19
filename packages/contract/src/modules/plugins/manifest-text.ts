import { KERNEL_NAMESPACE, Message, MessageKey, stampNamespace } from "@ryot-io/i18n/message";
import { Schema } from "effect";

import {
	mapPropertySchemaText,
	type PropertySchema,
	propertySchemaCodec,
} from "../../schema/property-schema";
import { strictStruct } from "../../schema/utils";

/**
 * Manifest display text: a key without arguments in the declaring catalog. The kernel stamps the
 * owner's namespace wherever it stores or serves the text.
 */
export const ManifestText = strictStruct({ key: MessageKey });
export type ManifestText = typeof ManifestText.Type;

const KernelMessage = Message.check(
	Schema.makeFilter(
		(message) => message.namespace === KERNEL_NAMESPACE || "Expected a kernel message",
	),
);

/**
 * Manifest PropertySchema display text: manifest text, or a kernel message carried by kernel-provided
 * schema building blocks such as review fields.
 */
export const AuthoredSchemaText = Schema.Union([ManifestText, KernelMessage]);
export type AuthoredSchemaText = typeof AuthoredSchemaText.Type;

export const AuthoredPropertySchema = propertySchemaCodec(AuthoredSchemaText);
export type AuthoredPropertySchema = PropertySchema<AuthoredSchemaText>;

/** Stamps a manifest PropertySchema's manifest text with its owner's namespace. */
export const stampPropertySchema = (
	namespace: string,
	schema: AuthoredPropertySchema,
): PropertySchema =>
	mapPropertySchemaText(schema, (text) =>
		"namespace" in text ? text : stampNamespace(namespace, text),
	);
