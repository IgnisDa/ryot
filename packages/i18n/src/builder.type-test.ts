import type { ReactElement } from "react";

import type { MessageParams, NoArguments, SelectArgument, TextArgument } from "./builder";
import type { EntityReferenceParam, LocalMessage, Message } from "./message";
import type { RichTextBuilder } from "./react";

export type BuilderChecks = [
	Assert<Equal<MessageParams<NoArguments, Message>, []>>,
	Assert<Equal<MessageParams<Arguments, LocalMessage>, [Params<LocalMessage>]>>,
	Assert<
		Equal<
			Parameters<RichTextBuilder<{ summary: Arguments }>>,
			["summary", Params<Message | ReactElement>]
		>
	>,
];
type Assert<T extends true> = T;

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Arguments = { label: TextArgument; status: SelectArgument<"done" | "pending"> };

type Params<Nested> = {
	readonly status: "done" | "pending";
	readonly label: Nested | string | EntityReferenceParam;
};
