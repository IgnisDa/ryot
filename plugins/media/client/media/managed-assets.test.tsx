import { afterEach, describe, expect } from "bun:test";

import { type RyotClientAdapter, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { AssetArtWell, ManagedAssetProvider } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { flushRyotClient, mountRyotClient } from "../../tests/client/test-support";

afterEach(() => {
	document.body.innerHTML = "";
});

describe("AssetArtWell", () => {
	it.live(
		"keeps showing a placeholder instead of throwing when resolution fails",
		() =>
			Effect.gen(function* () {
				const adapter: Partial<RyotClientAdapter> = {
					query: () => Effect.succeed({}),
					resolveAssets: () => Effect.fail(new RyotClientError({ reason: "transport" })),
				};
				const asset = { type: "s3", key: "cover" } as const;
				const { unmount, container } = mountRyotClient(
					adapter,
					<ManagedAssetProvider assets={[asset]}>
						<AssetArtWell asset={asset} state="absent" className="w-10" monogram="Cover" />
					</ManagedAssetProvider>,
				);

				yield* Effect.promise(() => flushRyotClient());
				expect(container.querySelector("img")).toBeNull();
				expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
				unmount();
			}),
		testTimeout,
	);
});
