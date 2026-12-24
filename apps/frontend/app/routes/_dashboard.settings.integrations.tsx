import { useAutoAnimate } from "@formkit/auto-animate/react";
import {
	ActionIcon,
	Alert,
	Anchor,
	Box,
	Button,
	Container,
	Drawer,
	Flex,
	Group,
	Paper,
	Stack,
	Text,
	Title,
} from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import {
	CreateOrUpdateUserIntegrationDocument,
	DeleteUserIntegrationDocument,
	GenerateAuthTokenDocument,
	UserIntegrationsDocument,
} from "@ryot/generated/graphql/backend/graphql";
import { changeCase, getActionIntent, processSubmission } from "@ryot/ts-utils";
import {
	IconEye,
	IconEyeClosed,
	IconPencil,
	IconTrash,
} from "@tabler/icons-react";
import { type ReactNode, useState } from "react";
import { data, Form, useActionData, useLoaderData } from "react-router";
import { match } from "ts-pattern";
import { withQuery } from "ufo";
import { z } from "zod";
import { CopyableTextInput } from "~/components/common";
import { IntegrationLogs } from "~/components/integration-logs";
import {
	createOrUpdateSchema,
	type Integration,
	shouldShowUrl,
} from "~/components/routes/settings-integrations/config";
import { CreateOrUpdateModal } from "~/components/routes/settings-integrations/create-or-update-modal";
import { applicationBaseUrl } from "~/lib/shared/constants";
import { dayjsLib } from "~/lib/shared/date-utils";
import { useConfirmSubmit, useDashboardLayoutData } from "~/lib/shared/hooks";
import { openConfirmationModal } from "~/lib/shared/ui-utils";
import { createToastHeaders, serverGqlService } from "~/lib/utilities.server";
import type { Route } from "./+types/_dashboard.settings.integrations";

export const loader = async ({ request }: Route.LoaderArgs) => {
	const [{ userIntegrations }] = await Promise.all([
		serverGqlService.authenticatedRequest(
			request,
			UserIntegrationsDocument,
			undefined,
		),
	]);
	return { userIntegrations };
};

export const meta = () => {
	return [{ title: "Integrations Settings | Ryot" }];
};

export const action = async ({ request }: Route.ActionArgs) => {
	const formData = await request.clone().formData();
	const intent = getActionIntent(request);
	return await match(intent)
		.with("createOrUpdate", async () => {
			const submission = processSubmission(formData, createOrUpdateSchema);
			const consumedOn = formData.get("extraSettings.consumedOn");
			if (consumedOn === formData.get("originalConsumedOn")) {
				submission.extraSettings.consumedOn = undefined;
			} else if (consumedOn === "") {
				submission.extraSettings.consumedOn = "";
			}
			// DEV: Reason for this: https://stackoverflow.com/a/11424089/11667450
			submission.isDisabled = submission.isDisabled === true;
			await serverGqlService.authenticatedRequest(
				request,
				CreateOrUpdateUserIntegrationDocument,
				{
					input: submission,
				},
			);

			const isUpdate = Boolean(submission.integrationId);
			return data({ status: "success", generateAuthToken: false } as const, {
				headers: await createToastHeaders({
					type: "success",
					message: `Integration ${isUpdate ? "updated" : "created"} successfully`,
				}),
			});
		})
		.with("delete", async () => {
			const submission = processSubmission(formData, deleteSchema);
			await serverGqlService.authenticatedRequest(
				request,
				DeleteUserIntegrationDocument,
				submission,
			);
			return data({ status: "success", generateAuthToken: false } as const, {
				headers: await createToastHeaders({
					type: "success",
					message: "Integration deleted successfully",
				}),
			});
		})
		.with("generateAuthToken", async () => {
			const { generateAuthToken } = await serverGqlService.authenticatedRequest(
				request,
				GenerateAuthTokenDocument,
				{},
			);
			return data({ status: "success", generateAuthToken } as const);
		})
		.run();
};

export default function Page() {
	const loaderData = useLoaderData<typeof loader>();
	const actionData = useActionData<typeof action>();
	const [createOrUpdateData, setCreateOrUpdateData] = useState<
		Integration | null | undefined
	>();

	return (
		<Container size="xs">
			<Stack>
				<Title>Integrations settings</Title>
				{loaderData.userIntegrations.length > 0 ? (
					loaderData.userIntegrations.map((i, idx) => (
						<DisplayIntegration
							integration={i}
							key={`${i.id}-${idx}`}
							setCreateOrUpdateData={setCreateOrUpdateData}
						/>
					))
				) : (
					<Text>No integrations configured</Text>
				)}
				<Box w="100%">
					<Group justify="space-between">
						<Form
							replace
							method="POST"
							action={withQuery(".", { intent: "generateAuthToken" })}
						>
							<Button
								variant="light"
								color="orange"
								radius="md"
								type="submit"
								size="xs"
								fullWidth
							>
								Create API token
							</Button>
						</Form>
						<Button
							size="xs"
							variant="light"
							radius="md"
							onClick={() => {
								setCreateOrUpdateData(null);
							}}
						>
							Add new integration
						</Button>
					</Group>
					<CreateOrUpdateModal
						key={createOrUpdateData?.id}
						integrationData={createOrUpdateData}
						close={() => setCreateOrUpdateData(undefined)}
					/>
				</Box>
				{actionData?.generateAuthToken ? (
					<Alert title="This token will be shown only once" color="yellow">
						<CopyableTextInput value={actionData.generateAuthToken} />
					</Alert>
				) : null}
			</Stack>
		</Container>
	);
}

const DisplayIntegration = (props: {
	integration: Integration;
	setCreateOrUpdateData: (data: Integration | null) => void;
}) => {
	const { isAccessLinkSession } = useDashboardLayoutData();
	const [parent] = useAutoAnimate();
	const [integrationUrlOpened, { toggle: integrationUrlToggle }] =
		useDisclosure(false);
	const [
		integrationTriggerResultOpened,
		{ toggle: integrationTriggerResultToggle },
	] = useDisclosure(false);
	const submit = useConfirmSubmit();

	const integrationUrl = `${applicationBaseUrl}/_i/${props.integration.id}`;

	const integrationDisplayName = [
		changeCase(props.integration.provider),
		props.integration.name,
	]
		.filter(Boolean)
		.join(" - ");

	const firstRow = [
		<Text size="sm" fw="bold" key="name">
			{integrationDisplayName}
		</Text>,
		props.integration.isDisabled ? (
			<Text size="xs" key="isPaused">
				Paused
			</Text>
		) : undefined,
		props.integration.triggerResult.length > 0 ? (
			<Anchor
				size="sm"
				key="triggerResult"
				onClick={() => integrationTriggerResultToggle()}
			>
				Show logs
			</Anchor>
		) : undefined,
	]
		.filter(Boolean)
		.map<ReactNode>((s) => s)
		.reduce((prev, curr) => [prev, " • ", curr]);

	return (
		<>
			<Drawer
				opened={integrationTriggerResultOpened}
				title={`Logs for ${integrationDisplayName}`}
				onClose={() => integrationTriggerResultToggle()}
			>
				<IntegrationLogs entries={props.integration.triggerResult} />
			</Drawer>
			<Paper p="xs" withBorder>
				<Stack ref={parent}>
					<Flex align="center" justify="space-between">
						<Box>
							<Group gap={4}>{firstRow}</Group>
							<Text size="xs">
								Created: {dayjsLib(props.integration.createdOn).fromNow()}
							</Text>
							{props.integration.lastFinishedAt ? (
								<Text size="xs">
									Last finished:{" "}
									{dayjsLib(props.integration.lastFinishedAt).fromNow()}
								</Text>
							) : null}
							{props.integration.syncToOwnedCollection ? (
								<Text size="xs">Being synced to "Owned" collection</Text>
							) : null}
						</Box>
						<Group>
							{shouldShowUrl(props.integration.provider) ? (
								<ActionIcon color="blue" onClick={integrationUrlToggle}>
									{integrationUrlOpened ? <IconEyeClosed /> : <IconEye />}
								</ActionIcon>
							) : null}
							<ActionIcon
								color="indigo"
								variant="subtle"
								aria-label={`Edit ${integrationDisplayName}`}
								onClick={() => {
									if (isAccessLinkSession) {
										notifications.show({
											color: "red",
											message:
												"You do not have permission to edit integrations",
										});
										return;
									}
									props.setCreateOrUpdateData(props.integration);
								}}
							>
								<IconPencil />
							</ActionIcon>
							<Form method="POST" action={withQuery(".", { intent: "delete" })}>
								<input
									type="hidden"
									name="integrationId"
									defaultValue={props.integration.id}
								/>
								<ActionIcon
									mt={4}
									color="red"
									type="submit"
									variant="subtle"
									onClick={(e) => {
										const form = e.currentTarget.form;
										e.preventDefault();
										if (isAccessLinkSession) {
											notifications.show({
												color: "red",
												message:
													"You do not have permission to delete integrations",
											});
											return;
										}
										openConfirmationModal(
											"Are you sure you want to delete this integration?",
											() => submit(form),
										);
									}}
								>
									<IconTrash />
								</ActionIcon>
							</Form>
						</Group>
					</Flex>
					{integrationUrlOpened ? (
						<CopyableTextInput value={integrationUrl} />
					) : null}
				</Stack>
			</Paper>
		</>
	);
};

const deleteSchema = z.object({
	integrationId: z.string(),
});
