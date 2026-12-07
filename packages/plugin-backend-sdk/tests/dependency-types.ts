import { type CheerioAPI, load } from "@ryot-io/plugin-backend-sdk/cheerio";
import { XMLParser } from "@ryot-io/plugin-backend-sdk/fast-xml-parser";
import { strFromU8, type Unzipped, unzipSync } from "@ryot-io/plugin-backend-sdk/fflate";
import { parse, type ParseResult } from "@ryot-io/plugin-backend-sdk/papaparse";
import type { Innertube } from "@ryot-io/plugin-backend-sdk/youtubei";
import { YTNodes } from "@ryot-io/plugin-backend-sdk/youtubei";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

const schema = Schema.Struct({ value: Schema.String });
const effectValue: Effect.Effect<string, Schema.SchemaError> = Schema.decodeEffect(schema)({
	value: "typed",
}).pipe(Effect.map(({ value }) => value));

const document: CheerioAPI = load("<main>typed</main>");
const videoNode = YTNodes.Video;
type CreatedInnertube = Awaited<ReturnType<typeof Innertube.create>>;
declare const client: CreatedInnertube;
const typedClient: Innertube = client;

const archive: Unzipped = unzipSync(new Uint8Array());
const decoded: string = strFromU8(new Uint8Array());
const xml: unknown = new XMLParser().parse("<main>typed</main>");
const rows: ParseResult<Record<string, string>> = parse<Record<string, string>>("a,b\n1,2", {
	header: true,
});

void xml;
void rows;
void archive;
void decoded;
void document;
void videoNode;
void effectValue;
void typedClient;
