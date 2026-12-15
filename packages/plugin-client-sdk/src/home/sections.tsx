import {
	ClientSection,
	type ClientSectionRegistration,
	type LocalPluginReference,
	sectionReference,
	useClientSections,
} from "../sections/sections";

export type HomeSectionProps = { readonly reference: LocalPluginReference };

export const useHomeSections = () => useClientSections("home");

export const HomeSection = ({
	registration,
}: {
	readonly registration: ClientSectionRegistration<HomeSectionProps>;
}) => (
	<ClientSection
		registration={registration}
		props={{ reference: sectionReference(registration) }}
	/>
);
