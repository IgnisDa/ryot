import { expect } from "bun:test";

import { ProviderEntityBadRequest } from "@ryot-io/contract/modules/entity-providers/schemas";
import { testFormatters, testKernelText, testText } from "@ryot-io/kernel-messages/testing";
import { it } from "@voila.dev/effect-bun-test";

import { describeSearchFailure, transportFailure } from "#/modules/provider-add/search-failure";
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

it("reports a provider error without claiming the server was unreachable", () => {
	expect(describe(searchFailed({ code: "provider-error" }), "Beta Provider")).toEqual({
		retryable: true,
		title: testText("Beta Provider couldn't complete the search"),
		detail: testText("The provider returned an error. Try again later."),
	});
});

it("keeps the transport copy for failures that are not declared search refusals", () => {
	const transport = transportFailure(testKernelText);
	expect(
		describe(new ProviderAddLoadError({ stage: "search", cause: "Unavailable" }), "Beta Provider"),
	).toEqual(transport);
	expect(describe(new Error("offline"), "Beta Provider")).toEqual(transport);
});
