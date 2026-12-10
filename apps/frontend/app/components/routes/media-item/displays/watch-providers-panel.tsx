import { Anchor, Flex, Image, Stack, Switch, Tabs, Text } from "@mantine/core";
import type { WatchProvider } from "@ryot/generated/graphql/backend/graphql";
import { useState } from "react";
import { MediaScrollArea } from "~/components/media/base-display";
import { useCoreDetails, useUserPreferences } from "~/lib/shared/hooks";
import {
	getDefaultWatchProviderCountry,
	getWatchProviderCountryName,
} from "~/lib/shared/watch-provider-countries";
import { JUST_WATCH_URL } from "../constants";

export function WatchProvidersPanel(props: { providers: WatchProvider[] }) {
	const coreDetails = useCoreDetails();
	const userPreferences = useUserPreferences();
	const [showAllCountries, setShowAllCountries] = useState(false);
	const country =
		userPreferences.general.watchProviderCountry ??
		getDefaultWatchProviderCountry(
			coreDetails.frontend.defaultWatchProviderCountry,
		);
	const filteredCountry = showAllCountries ? null : country;
	const countryName = filteredCountry
		? getWatchProviderCountryName(filteredCountry)
		: null;
	const providers = filteredCountry
		? props.providers.filter((provider) =>
				provider.languages.includes(filteredCountry),
			)
		: props.providers;

	return (
		<Tabs.Panel value="watchProviders">
			<MediaScrollArea>
				<Stack gap="sm">
					{props.providers.length > 0 && (
						<>
							{country && (
								<Switch
									checked={showAllCountries}
									label="Show all countries"
									onChange={(event) =>
										setShowAllCountries(event.currentTarget.checked)
									}
								/>
							)}
							<Text size="sm">
								{countryName ?? "All countries"} ·{" "}
								<Anchor
									target="_blank"
									href={JUST_WATCH_URL}
									rel="noopener noreferrer"
								>
									JustWatch
								</Anchor>
							</Text>
						</>
					)}
					{providers.map((provider) => (
						<Flex key={provider.name} gap="md" align="center">
							<Image h={80} w={80} radius="md" src={provider.image} />
							<Stack gap={0}>
								<Text>{provider.name}</Text>
								{!filteredCountry && (
									<Text size="xs">
										{provider.languages
											.map(getWatchProviderCountryName)
											.sort((a, b) => a.localeCompare(b, "en"))
											.join(" · ")}
									</Text>
								)}
							</Stack>
						</Flex>
					))}
					{providers.length === 0 && (
						<Text>
							{props.providers.length > 0 && countryName
								? `No watch providers in ${countryName}`
								: "No watch providers"}
						</Text>
					)}
				</Stack>
			</MediaScrollArea>
		</Tabs.Panel>
	);
}
