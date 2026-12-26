import { expect } from "bun:test";

import { ProviderEntityBadRequest } from "@ryot-io/contract/modules/entity-providers/schemas";
import { testFormatters, testKernelText, testText } from "@ryot-io/kernel-messages/testing";
import { it } from "@voila.dev/effect-bun-test";

import { describeSearchFailure } from "#/modules/provider-add/search-failure";
import { ProviderAddLoadError } from "#/modules/provider-add/service";

const searchFailed = (
	cause: Extract<ProviderEntityBadRequest["reason"], { readonly code: "search-failed" }>["cause"],
) =>
	new ProviderAddLoadError({
		stage: "search",
		cause: new ProviderEntityBadRequest({ reason: { cause, code: "search-failed" } }),
	});

const describe = (error: unknown, providerName: string) =>
	describeSearchFailure(testKernelText, testFormatters, error, providerName);

it("names the missing configuration when the provider is not configured", () => {
	expect(
		describe(
			searchFailed({ code: "missing-config", configNames: ["Alpha Provider API key"] }),
			"Alpha Provider",
		),
	).toEqual({
		retryable: false,
		title: testText("Alpha Provider isn't configured on this server"),
		detail: testText(
			"Your server administrator needs to add Alpha Provider API key to this plugin's settings.",
		),
	});
});
