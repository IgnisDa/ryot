import { BrowserRecognition, BrowserRecognitionInput } from "@ryot-io/plugin-backend-sdk/browser";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

export default defineOperation({
	slug: "recognize-page",
	output: BrowserRecognition,
	input: BrowserRecognitionInput,
	name: "Fixture page recognition",
	run: ({ page }) =>
		Effect.succeed({
			output: page.title === undefined ? null : { label: page.title, subject: { url: page.url } },
		}),
});
