import { Effect } from "effect";
import { Playwright, PlaywrightSpawner } from "effect-playwright";

import { analyticsSearch, analyticsSection } from "~/fixtures/kernel/analytics-location";
import { createFitnessAnalyticsFixture } from "~/fixtures/plugins/fitness/analytics";
import { createMediaAnalyticsFixture } from "~/fixtures/plugins/media/analytics";
import { activePluginIframe, signInThroughHostedOAuth } from "~/support/browser";
import { expect, it } from "~/support/effect-test";

for (const domain of ["media", "fitness"] as const) {
	it.live(
		`previews the shared ${domain} Analytics report as a PNG across themes and viewports`,
		() =>
			Effect.gen(function* () {
				const fixture = yield* domain === "media"
					? createMediaAnalyticsFixture()
					: createFitnessAnalyticsFixture();
				const browser = yield* Playwright.Browser;
				const page = yield* browser.newPage({ viewport: { width: 1280, height: 800 } });
				const section = analyticsSection(fixture.reference.pluginId, domain);
				yield* signInThroughHostedOAuth(page, fixture.account.email, fixture.account.password, {
					entryPath: `/v/k/analytics?${analyticsSearch(fixture.reportingSelection, { section })}`,
				});
				const frame = activePluginIframe(page).contentFrame();
				const save = frame.getByRole("button", { exact: true, name: "Save image" });
				yield* save.waitFor();

				for (const mode of [
					{ width: 1280, height: 800, colorScheme: "light" },
					{ width: 390, height: 844, colorScheme: "dark" },
				] as const) {
					yield* page.setViewportSize({ width: mode.width, height: mode.height });
					yield* page.use((native) =>
						native.emulateMedia({ reducedMotion: "reduce", colorScheme: mode.colorScheme }),
					);
					yield* save.click();
					const dialog = frame.getByRole("dialog");
					const preview = dialog.getByRole("img");
					yield* preview.waitFor();
					yield* preview.waitForFunction(
						(element) => element instanceof HTMLImageElement && element.naturalWidth > 0,
					);
					expect(
						yield* dialog.evaluate((element) => element.scrollWidth <= element.clientWidth),
					).toBe(true);
					const image = yield* preview.evaluate((bitmap) => {
						if (!(bitmap instanceof HTMLImageElement)) {
							throw new Error("Missing report image");
						}
						const canvas = document.createElement("canvas");
						canvas.width = bitmap.naturalWidth;
						canvas.height = bitmap.naturalHeight;
						const context = canvas.getContext("2d");
						if (context === null) {
							throw new Error("Canvas unavailable");
						}
						context.drawImage(bitmap, 0, 0);
						const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
						const colors = new Set<number>();
						for (let index = 0; index < pixels.length; index += 4) {
							colors.add(
								((pixels[index] ?? 0) << 16) |
									((pixels[index + 1] ?? 0) << 8) |
									(pixels[index + 2] ?? 0),
							);
						}

						return {
							opaque: pixels[3],
							width: canvas.width,
							colors: colors.size,
							height: canvas.height,
						};
					});
					expect(image.width).toBe(1200);
					expect(image.height).toBeGreaterThan(1000);
					expect(image.height).toBeLessThanOrEqual(6020);
					expect(image.colors).toBeGreaterThan(100);
					expect(image.opaque).toBe(255);
					yield* dialog.getByRole("button", { name: "Close" }).click();
					yield* save.waitFor();
				}
			}).pipe(PlaywrightSpawner.withBrowser),
	);
}
