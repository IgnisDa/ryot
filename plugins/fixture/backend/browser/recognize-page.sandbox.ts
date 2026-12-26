import { definePageRecognition } from "@ryot-io/plugin-backend-sdk/browser";
import { Effect } from "@ryot-io/plugin-kit/effect";

export default definePageRecognition({
	slug: "recognize-page",
	name: "Fixture page recognition",
	run: ({ page }) =>
		Effect.succeed(
			page.title === undefined ? null : { label: page.title, subject: { url: page.url } },
		),
});
