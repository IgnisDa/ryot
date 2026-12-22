import { HttpApi, OpenApi } from "effect/http-api";

import { AccountDeletionGroup, AccountGroup } from "./modules/account/contract";
import { ApplicationsGroup } from "./modules/applications/contract";
import { UploadsGroup, UploadTransfersGroup } from "./modules/assets/contract";
import { AssistantGroup } from "./modules/assistant/contract";
import { AutomationsGroup } from "./modules/automations/contract";
import { BackupDownloadsGroup, BackupsGroup } from "./modules/backups/contract";
import { BrowserSourcesGroup } from "./modules/browser-sources/contract";
import { CalendarSourcesGroup } from "./modules/calendar-sources/contract";
import { CollectionsGroup } from "./modules/collections/contract";
import { ContentReportsAdminGroup, ContentReportsGroup } from "./modules/content-reports/contract";
import { EntitiesGroup } from "./modules/entities/contract";
import { EntityProvidersGroup } from "./modules/entity-providers/contract";
import { EntityUserDataGroup } from "./modules/entity-user-data/contract";
import { EventsGroup } from "./modules/events/contract";
import { ImportDownloadsGroup, ImportsGroup } from "./modules/imports/contract";
import { InstanceAdminGroup } from "./modules/instance-admin/contract";
import { ServerLogDownloadsGroup, ServerLogsGroup } from "./modules/instance-admin/logs";
import { IntegrationsGroup } from "./modules/integrations/contract";
import { LiveUpdatesGroup } from "./modules/live-updates/contract";
import { NotificationsGroup } from "./modules/notifications/contract";
import { OAuthConnectionsGroup } from "./modules/oauth-connections/contract";
import { PageBundlesGroup, PagesGroup } from "./modules/pages/contract";
import { PluginDownloadsGroup, PluginsGroup } from "./modules/plugins/contract";
import { PublishingGroup, VisitorsGroup } from "./modules/publishing/contract";
import { RelationshipsGroup } from "./modules/relationships/contract";
import { ReleaseNotesGroup } from "./modules/release-notes/contract";
import { RemindersGroup } from "./modules/reminders/contract";
import { AdminRyotQLGroup, RyotQLGroup } from "./modules/ryotql/contract";
import { SystemGroup } from "./modules/system/contract";
import { TestSupportGroup } from "./modules/test-support/contract";
import { UpgradeReportGroup } from "./modules/upgrade-report/contract";

export type RyotHttpApiGroups =
	| typeof PagesGroup
	| typeof SystemGroup
	| typeof EventsGroup
	| typeof RyotQLGroup
	| typeof BackupsGroup
	| typeof AccountGroup
	| typeof UploadsGroup
	| typeof ImportsGroup
	| typeof PluginsGroup
	| typeof EntitiesGroup
	| typeof VisitorsGroup
	| typeof AssistantGroup
	| typeof RemindersGroup
	| typeof ServerLogsGroup
	| typeof PublishingGroup
	| typeof AutomationsGroup
	| typeof CollectionsGroup
	| typeof PageBundlesGroup
	| typeof TestSupportGroup
	| typeof AdminRyotQLGroup
	| typeof LiveUpdatesGroup
	| typeof ApplicationsGroup
	| typeof IntegrationsGroup
	| typeof ReleaseNotesGroup
	| typeof UpgradeReportGroup
	| typeof RelationshipsGroup
	| typeof InstanceAdminGroup
	| typeof NotificationsGroup
	| typeof ContentReportsGroup
	| typeof EntityUserDataGroup
	| typeof BrowserSourcesGroup
	| typeof AccountDeletionGroup
	| typeof UploadTransfersGroup
	| typeof BackupDownloadsGroup
	| typeof EntityProvidersGroup
	| typeof CalendarSourcesGroup
	| typeof ImportDownloadsGroup
	| typeof PluginDownloadsGroup
	| typeof OAuthConnectionsGroup
	| typeof ServerLogDownloadsGroup
	| typeof ContentReportsAdminGroup;

export const RyotHttpApi: HttpApi.HttpApi<"ryot", RyotHttpApiGroups> = HttpApi.make("ryot")
	.add(AssistantGroup)
	.add(SystemGroup)
	.add(AutomationsGroup)
	.add(BackupsGroup)
	.add(BackupDownloadsGroup)
	.add(RelationshipsGroup)
	.add(EntitiesGroup)
	.add(EntityProvidersGroup)
	.add(EntityUserDataGroup)
	.add(AccountGroup)
	.add(AccountDeletionGroup)
	.add(ApplicationsGroup)
	.add(UpgradeReportGroup)
	.add(EventsGroup)
	.add(UploadsGroup)
	.add(UploadTransfersGroup)
	.add(CalendarSourcesGroup)
	.add(RemindersGroup)
	.add(ContentReportsGroup)
	.add(ContentReportsAdminGroup)
	.add(PublishingGroup)
	.add(VisitorsGroup)
	.add(CollectionsGroup)
	.add(PagesGroup)
	.add(PageBundlesGroup)
	.add(InstanceAdminGroup)
	.add(ServerLogsGroup)
	.add(ServerLogDownloadsGroup)
	.add(TestSupportGroup)
	.add(ImportsGroup)
	.add(ImportDownloadsGroup)
	.add(IntegrationsGroup)
	.add(BrowserSourcesGroup)
	.add(OAuthConnectionsGroup)
	.add(RyotQLGroup)
	.add(AdminRyotQLGroup)
	.add(LiveUpdatesGroup)
	.add(NotificationsGroup)
	.add(PluginsGroup)
	.add(PluginDownloadsGroup)
	.add(ReleaseNotesGroup)
	.annotate(OpenApi.Title, "Ryot API")
	.annotate(OpenApi.Description, "API documentation for the Ryot backend");
