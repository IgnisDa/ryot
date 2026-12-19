import {
	COMMON_HTML,
	CURRENCY,
	EntityDecoder,
	XMLParser,
} from "@ryot-io/plugin-backend-sdk/fast-xml-parser";

/** An XML parser that keeps text as strings and decodes HTML and currency entities. */
export const createXmlParser = (options: {
	readonly attributes: boolean;
	readonly isArray: (tagName: string) => boolean;
}) =>
	new XMLParser({
		parseTagValue: false,
		isArray: options.isArray,
		ignoreAttributes: !options.attributes,
		entityDecoder: new EntityDecoder({
			numericAllowed: true,
			namedEntities: { ...COMMON_HTML, ...CURRENCY },
			limit: { applyLimitsTo: "all", maxExpandedLength: 100_000, maxTotalExpansions: Infinity },
		}),
	});
