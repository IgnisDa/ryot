import { type CheerioAPI, load } from "@ryot-io/plugin-backend-sdk/cheerio";
import { XMLParser } from "@ryot-io/plugin-backend-sdk/fast-xml-parser";
import { strFromU8, type Unzipped, unzipSync } from "@ryot-io/plugin-backend-sdk/fflate";
import { parse, type ParseResult } from "@ryot-io/plugin-backend-sdk/papaparse";
import type { Innertube } from "@ryot-io/plugin-backend-sdk/youtubei";
import { YTNodes } from "@ryot-io/plugin-backend-sdk/youtubei";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

const schema = Schema.Struct({ value: Schema.String });
export const decodedValue: Effect.Effect<string, Schema.SchemaError> = Schema.decodeEffect(schema)({
	value: "typed",
}).pipe(Effect.map(({ value }) => value));

load("<main>typed</main>") satisfies CheerioAPI;
YTNodes.Video satisfies unknown;
type CreatedInnertube = Awaited<ReturnType<typeof Innertube.create>>;
declare const client: CreatedInnertube;
client satisfies Innertube;

unzipSync(new Uint8Array()) satisfies Unzipped;
strFromU8(new Uint8Array()) satisfies string;
new XMLParser().parse("<main>typed</main>") satisfies unknown;
parse<Record<string, string>>("a,b\n1,2", { header: true }) satisfies ParseResult<
	Record<string, string>
>;
