import { Effect } from "effect";
import { useState, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router";
import { match } from "ts-pattern";

import { RegistrationSection } from "~/features/account/RegistrationSection";
import { beginOidcSignIn, sendLoginCode, verifyLoginCode } from "~/features/account/sign-in.server";
import { PricingSection } from "~/features/billing/Pricing";
import { ContactSection } from "~/features/contact/ContactSection";
import { submitContact } from "~/features/contact/submission.server";
import { HeroSection } from "~/features/marketing/HeroSection";
import { HistorySection, HostingSection } from "~/features/marketing/HostingSections";
import { FitnessSection, MediaSection, PluginsSection } from "~/features/marketing/ProductSections";
import { QuestionsSection } from "~/features/marketing/QuestionsSection";
import { RyoSection } from "~/features/marketing/RyoSection";
import { getSafeRedirectPath, useConfigData } from "~/lib/general";
import { fromPromise } from "~/server/effect.server";
import { getActionIntent } from "~/server/forms.server";
import { runPromise } from "~/server/runtime.server";

import type { Route } from "./+types/_index";

export const action = ({ request }: Route.ActionArgs) =>
	runPromise(
		Effect.gen(function* () {
			const form = yield* fromPromise(() => request.formData());
			return yield* match(getActionIntent(request))
				.with("sendLoginCode", () => sendLoginCode(request, form))
				.with("registerWithEmail", () => verifyLoginCode(form))
				.with("registerWithOidc", () => beginOidcSignIn(form))
				.with("contactSubmission", () => submitContact(request, form))
				.otherwise(() => Effect.succeed(new Response(null, { status: 400 })));
		}).pipe(
			Effect.catchIf((error): error is Response => error instanceof Response, Effect.succeed),
		),
	);

const subscribeToNothing = () => () => {};

export default function Page() {
	const [searchParams] = useSearchParams();
	// "/" is prerendered without a query string, so query-driven states must wait for hydration.
	const isHydrated = useSyncExternalStore(
		subscribeToNothing,
		() => true,
		() => false,
	);
	const { data: configData } = useConfigData();
	const [loginOtpTurnstileToken, setLoginOtpTurnstileToken] = useState("");
	const [contactTurnstileToken, setContactTurnstileToken] = useState("");

	const query = isHydrated
		? {
				email: searchParams.get("email") ?? undefined,
				redirectTo: getSafeRedirectPath(searchParams.get("redirectTo")),
			}
		: {};

	return (
		<>
			<HeroSection />
			<MediaSection />
			<FitnessSection />
			<PluginsSection />
			<RyoSection />
			<HistorySection />
			<HostingSection />
			<PricingSection configData={configData} />
			<QuestionsSection
				contact={
					<ContactSection
						turnstileToken={contactTurnstileToken}
						setTurnstileToken={setContactTurnstileToken}
						turnstileSiteKey={configData?.turnstileSiteKey}
						submitted={isHydrated && searchParams.get("contactSubmission") === "true"}
					/>
				}
			/>
			<RegistrationSection
				query={query}
				configData={configData}
				loginOtpTurnstileToken={loginOtpTurnstileToken}
				setLoginOtpTurnstileToken={setLoginOtpTurnstileToken}
			/>
		</>
	);
}
