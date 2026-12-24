import {
	Anchor,
	Button,
	Checkbox,
	Collapse,
	Group,
	Modal,
	MultiSelect,
	NumberInput,
	Select,
	Stack,
	Textarea,
	TextInput,
	Title,
	Tooltip,
} from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { IntegrationProvider } from "@ryot/generated/graphql/backend/graphql";
import { kebabCase } from "@ryot/ts-utils";
import { useState } from "react";
import { Form } from "react-router";
import { withQuery } from "ufo";
import { PRO_REQUIRED_MESSAGE } from "~/lib/shared/constants";
import {
	useApplicationEvents,
	useCoreDetails,
	useNonHiddenUserCollections,
} from "~/lib/shared/hooks";
import { convertEnumToSelectData } from "~/lib/shared/ui-utils";
import {
	type FieldConfig,
	type Integration,
	isProProvider,
	PROVIDER_CONFIGS,
	supportsConsumedOn,
	supportsProgressAdjustment,
	supportsSyncToOwnedCollection,
} from "./config";

const MINIMUM_PROGRESS = "2";
const MAXIMUM_PROGRESS = "95";

const ProviderField = (props: {
	field: FieldConfig;
	defaultValue?: unknown;
}) => {
	const collections = useNonHiddenUserCollections();

	const fieldName = `providerSpecifics.${props.field.name}`;
	const value = props.defaultValue;

	switch (props.field.type) {
		case "text":
		case "password":
			return (
				<TextInput
					name={fieldName}
					type={props.field.type}
					label={props.field.label}
					required={!props.field.notRequired}
					description={props.field.description}
					placeholder={props.field.placeholder}
					defaultValue={(value as string) || undefined}
				/>
			);
		case "number":
			return (
				<NumberInput
					name={fieldName}
					label={props.field.label}
					required={!props.field.notRequired}
					description={props.field.description}
					defaultValue={(value as number) || undefined}
					hideControls={props.field.name.includes("ProfileId")}
				/>
			);
		case "select":
			return (
				<Select
					name={fieldName}
					label={props.field.label}
					data={props.field.options}
					required={!props.field.notRequired}
					description={props.field.description}
					searchable={props.field.name === "youtubeMusicTimezone"}
					defaultValue={
						props.field.name === "youtubeMusicTimezone" && !value
							? Intl.DateTimeFormat().resolvedOptions().timeZone
							: props.field.name === "jellyfinSinkMetadataProvider" && !value
								? "tmdb"
								: (value as string) || undefined
					}
				/>
			);
		case "multiselect":
			return (
				<MultiSelect
					searchable
					name={fieldName}
					label={props.field.label}
					required={!props.field.notRequired}
					description={props.field.description}
					defaultValue={(value as string[]) || undefined}
					data={collections.map((c) => ({
						value: c.id,
						label: c.name,
					}))}
				/>
			);
		case "textarea":
			return (
				<Textarea
					name={fieldName}
					label={props.field.label}
					rows={props.field.rows || 4}
					required={!props.field.notRequired}
					description={props.field.description}
					placeholder={props.field.placeholder}
					defaultValue={
						Array.isArray(value)
							? (value as string[]).join("\n")
							: (value as string) || undefined
					}
				/>
			);
		default:
			return null;
	}
};

const ProviderFields = (props: {
	provider: IntegrationProvider;
	integrationData?: Integration | null;
}) => {
	const config = PROVIDER_CONFIGS[props.provider];
	if (!config) return null;

	return config.fields?.map((field) => (
		<ProviderField
			key={field.name}
			field={field}
			defaultValue={
				props.integrationData?.providerSpecifics?.[
					field.name as keyof typeof props.integrationData.providerSpecifics
				]
			}
		/>
	));
};

export const CreateOrUpdateModal = (props: {
	close: () => void;
	integrationData: Integration | null | undefined;
}) => {
	const coreDetails = useCoreDetails();
	const events = useApplicationEvents();
	const [provider, setProvider] = useState<IntegrationProvider | undefined>(
		props.integrationData?.provider,
	);
	const [isAdvancedSettingsOpened, { toggle: toggleAdvancedSettings }] =
		useDisclosure(false);

	const isUpdating = Boolean(props.integrationData?.id);
	const originalConsumedOn =
		props.integrationData?.extraSettings.consumedOn ?? "";
	const disableCreationButtonBecauseProRequired =
		!coreDetails.isServerKeyValidated && provider && isProProvider(provider);

	return (
		<Modal
			centered
			onClose={props.close}
			withCloseButton={false}
			opened={props.integrationData !== undefined}
		>
			<Form
				replace
				method="POST"
				onSubmit={() => {
					if (provider) events.createOrUpdateIntegration(provider, isUpdating);
					props.close();
				}}
				action={withQuery(".", { intent: "createOrUpdate" })}
			>
				{props.integrationData && (
					<input
						type="hidden"
						name="integrationId"
						defaultValue={props.integrationData.id}
					/>
				)}
				<Stack>
					<Title order={3}>
						{isUpdating ? "Update" : "Create"} integration
					</Title>
					{!isUpdating ? (
						<Select
							required
							searchable
							name="provider"
							label="Select a provider"
							defaultValue={props.integrationData?.provider}
							data={convertEnumToSelectData(IntegrationProvider)}
							onChange={(e) => setProvider(e as IntegrationProvider)}
						/>
					) : null}
					{provider ? (
						<Anchor
							size="xs"
							target="_blank"
							href={`${coreDetails.docsLink}/integrations/${kebabCase(provider)}.html`}
						>
							Click here to see the documentation for this source
						</Anchor>
					) : null}
					{provider && (
						<ProviderFields
							provider={provider}
							integrationData={props.integrationData}
						/>
					)}
					{provider && supportsSyncToOwnedCollection(provider) ? (
						<Tooltip
							label="Only available for Pro users"
							disabled={coreDetails.isServerKeyValidated}
						>
							<Checkbox
								name="syncToOwnedCollection"
								label="Sync to Owned collection"
								disabled={!coreDetails.isServerKeyValidated}
								styles={{ body: { display: "flex", alignItems: "center" } }}
								description={`Checking this will also sync items in your library to the "Owned" collection`}
								defaultChecked={
									props.integrationData?.syncToOwnedCollection || undefined
								}
							/>
						</Tooltip>
					) : undefined}
					<Checkbox
						name="isDisabled"
						label="Pause integration"
						defaultChecked={props.integrationData?.isDisabled || undefined}
					/>
					{provider && (
						<Group justify="end">
							<Button
								size="compact-xs"
								variant="subtle"
								onClick={toggleAdvancedSettings}
							>
								{isAdvancedSettingsOpened ? "Hide" : "Show"} advanced settings
							</Button>
						</Group>
					)}
					<Collapse in={isAdvancedSettingsOpened}>
						<Stack>
							<TextInput
								name="name"
								label="Name"
								defaultValue={props.integrationData?.name || undefined}
							/>
							{provider && supportsConsumedOn(provider) ? (
								<>
									<input
										type="hidden"
										name="originalConsumedOn"
										value={originalConsumedOn}
									/>
									<TextInput
										label="Consumed on"
										name="extraSettings.consumedOn"
										defaultValue={originalConsumedOn}
										description="Use this name for new history entries from the next sync. Leave blank for the default provider."
									/>
								</>
							) : null}
							{provider && supportsProgressAdjustment(provider) ? (
								<Group wrap="nowrap">
									<NumberInput
										min={0}
										size="xs"
										max={100}
										required
										name="minimumProgress"
										label="Minimum progress"
										description="Progress will not be synced below this value"
										defaultValue={
											props.integrationData?.minimumProgress || MINIMUM_PROGRESS
										}
									/>
									<NumberInput
										min={0}
										required
										size="xs"
										max={100}
										name="maximumProgress"
										label="Maximum progress"
										description="After this value, progress will be marked as completed"
										defaultValue={
											props.integrationData?.maximumProgress || MAXIMUM_PROGRESS
										}
									/>
								</Group>
							) : null}
							<Checkbox
								label="Disable on continuous errors"
								name="extraSettings.disableOnContinuousErrors"
								description="If the integration fails 5 times in a row, it will be disabled"
								defaultChecked={
									props.integrationData?.extraSettings
										.disableOnContinuousErrors || undefined
								}
							/>
						</Stack>
					</Collapse>
					<Tooltip
						label={PRO_REQUIRED_MESSAGE}
						disabled={!disableCreationButtonBecauseProRequired}
					>
						<Button
							type="submit"
							disabled={disableCreationButtonBecauseProRequired}
						>
							{isUpdating ? "Update" : "Create"}
						</Button>
					</Tooltip>
				</Stack>
			</Form>
		</Modal>
	);
};
