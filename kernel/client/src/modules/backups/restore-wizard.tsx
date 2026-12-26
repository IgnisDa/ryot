import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotMutation } from "@ryot-io/plugin-client-sdk/react";
import type { SchemaFileUpload } from "@ryot-io/plugin-ui-sdk/schema-form";
import { Cause, Effect, Match } from "effect";
import { useState } from "react";

import { defineKernelMutation, type KernelOperationContext, runHostGroup } from "#/host-services";
import { isBackupFile } from "#/modules/backups/archive-file";
import { BackupRestoreConfirmStep } from "#/modules/backups/restore-confirm-step";
import {
	BACKUP_RESTORE_STEPS,
	type BackupRestoreFailure,
	backupRestoreFailure,
	type BackupRestoreStep,
} from "#/modules/backups/restore-failure";
import { BackupRestoreFileStep } from "#/modules/backups/restore-file-step";
import { useSchemaFileUpload } from "#/modules/ui/schema-form-upload";
import { WizardShell } from "#/modules/ui/wizard/wizard-shell";
import { wizardStepLabel } from "#/modules/ui/wizard/wizard-state";

const createRestoreMutation = defineKernelMutation(
	({ input, client, hostServices }: KernelOperationContext<string>) =>
		runHostGroup(hostServices, "backups", (group) =>
			group.createRestore({ payload: { uploadToken: input } }),
		).pipe(Effect.tap(() => client.mutationCompleted.refresh)),
);

export function BackupRestoreWizard(props: {
	readonly disabled: boolean;
	readonly onClose: () => void;
}) {
	const t = useT();
	const upload = useSchemaFileUpload();
	const uploadFile: SchemaFileUpload = (request) =>
		Effect.runPromise(
			Effect.flatMap(isBackupFile(request.source), (valid) =>
				valid
					? Effect.promise(() => upload(request))
					: Effect.succeed({
							kind: "failed" as const,
							message: t(kernelMessage("client.backups.file.not-a-backup")),
						}),
			),
		);
	const mutation = useRyotMutation(createRestoreMutation);
	const [step, setStep] = useState<BackupRestoreStep>("choose");
	const [uploadToken, setUploadToken] = useState<string | undefined>();
	const [failure, setFailure] = useState<undefined | BackupRestoreFailure>();

	const startRestore = () => {
		return Effect.runPromise(
			Effect.gen(function* () {
				if (props.disabled || uploadToken === undefined) {
					return;
				}
				setFailure(undefined);
				const restored = yield* mutation.mutateEffect(uploadToken).pipe(
					Effect.as(true),
					Effect.catchCause((cause) =>
						Effect.sync(() => {
							const nextFailure = backupRestoreFailure(Cause.squash(cause));
							setFailure(nextFailure);
							if (nextFailure.step !== undefined) {
								setStep(nextFailure.step);
							}
							return false;
						}),
					),
				);
				if (restored) {
					props.onClose();
				}
			}),
		);
	};

	const changeToken = (token: string | undefined) => {
		setFailure(undefined);
		setUploadToken(token);
	};

	const goBack = () => {
		setFailure(undefined);
		setStep("choose");
	};

	const stepHeadings = {
		choose: t(kernelMessage("client.backups.wizard.step.choose")),
		confirm: t(kernelMessage("client.backups.wizard.step.confirm")),
	} as const satisfies Record<BackupRestoreStep, string>;

	const stepBody = Match.value(step).pipe(
		Match.when("choose", () => (
			<BackupRestoreFileStep
				uploadFile={uploadFile}
				uploadToken={uploadToken}
				onTokenChange={changeToken}
				onContinue={() => setStep("confirm")}
			/>
		)),
		Match.when("confirm", () => (
			<BackupRestoreConfirmStep
				onBack={goBack}
				disabled={props.disabled}
				pending={mutation.isPending}
				failureDetail={failure?.detail}
				onRestore={() => void startRestore()}
			/>
		)),
		Match.exhaustive,
	);

	return (
		<WizardShell
			onClose={props.onClose}
			title={t(kernelMessage("client.backups.wizard.title"))}
			closeLabel={t(kernelMessage("client.backups.wizard.close"))}
			stepLabel={wizardStepLabel(step, BACKUP_RESTORE_STEPS, stepHeadings)}
		>
			{stepBody}
		</WizardShell>
	);
}
