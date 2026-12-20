import { expect, test } from "bun:test";

import { escapeMarkdownText } from "@ryot-io/plugin-backend-sdk/markdown-text";

test("normalizes CRLF and preserves tabs and trailing spaces as literal text", () => {
	expect(escapeMarkdownText("\tindent\r\nnext\r\n\r\nlast")).toBe("&#9;indent\\\nnext\n\nlast");
	expect(escapeMarkdownText("Trailing  \nnext")).toBe("Trailing&#32;&#32;\\\nnext");
});
