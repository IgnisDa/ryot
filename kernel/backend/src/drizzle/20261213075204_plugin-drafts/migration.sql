ALTER TABLE "plugin_workspace" RENAME TO "plugin_draft";--> statement-breakpoint
ALTER TABLE "plugin_workspace_capture" RENAME TO "plugin_draft_capture";--> statement-breakpoint
ALTER TABLE "plugin_workspace_file" RENAME TO "plugin_draft_file";--> statement-breakpoint
ALTER TABLE "plugin_workspace_trial" RENAME TO "plugin_draft_trial";--> statement-breakpoint
ALTER TABLE "plugin_draft" RENAME CONSTRAINT "plugin_workspace_origin_check" TO "plugin_draft_origin_check";--> statement-breakpoint
ALTER TABLE "plugin_draft" RENAME CONSTRAINT "plugin_workspace_built_check" TO "plugin_draft_built_check";--> statement-breakpoint
ALTER TABLE "plugin_draft_capture" RENAME CONSTRAINT "plugin_workspace_capture_layout_check" TO "plugin_draft_capture_layout_check";--> statement-breakpoint
ALTER TABLE "plugin_draft_trial" RENAME CONSTRAINT "plugin_workspace_trial_kind_check" TO "plugin_draft_trial_kind_check";--> statement-breakpoint
ALTER INDEX "plugin_workspace_owner_user_id_idx" RENAME TO "plugin_draft_owner_user_id_idx";--> statement-breakpoint
ALTER INDEX "plugin_workspace_built_revision_id_idx" RENAME TO "plugin_draft_built_revision_id_idx";--> statement-breakpoint
ALTER TABLE "plugin_draft" RENAME CONSTRAINT "plugin_workspace_built_revision_fk" TO "plugin_draft_built_revision_fk";