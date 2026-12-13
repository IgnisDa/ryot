import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import {
	ApplicationActionUnavailable,
	ApplicationConflict,
} from "@ryot-io/contract/modules/applications/schemas";
import type {
	TemplateApproval,
	TemplateDesign,
	TemplatePlan,
	TrackerTemplate,
} from "@ryot-io/contract/modules/applications/templates";
import {
	type TrackerDefinition,
	TrackerDesign,
	type TrackerField,
} from "@ryot-io/contract/modules/applications/trackers";
import { sha256Base64Url } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

import { publishDerivedDataUpdated } from "#modules/live-updates/publish";
import type { AccountAdmission } from "#modules/mutations/account-admission";
import { DatabaseSession } from "#platform/db/session";

import type { ApplicationsRepository } from "./repository";
import { validDesign } from "./tracker-values";

const digest = (...parts: readonly unknown[]) => sha256Base64Url(stableStringify(parts));
const unavailable = () =>
	new ApplicationActionUnavailable({ reason: { code: "action-unavailable" } });
const stale = () => new ApplicationConflict({ reason: { code: "application-stale" } });

const portable = (row: TrackerDefinition, source?: string): TemplateDesign => {
	const key = (id: string) => (source ? digest(source, id) : id);
	return {
		name: row.name,
		itemName: row.itemName,
		entryName: row.entryName,
		hintFieldId: row.hintFieldId && key(row.hintFieldId),
		...(row.map ? { map: true } : {}),
		...(row.revisitFieldId ? { revisitFieldId: key(row.revisitFieldId) } : {}),
		fields: row.fields
			.filter((f) => !f.retired)
			.map((f) => ({
				kind: f.kind,
				name: f.name,
				id: key(f.id),
				retired: false,
				maximum: f.maximum,
				options: f.options
					.filter((o) => !o.retired)
					.map((o) => ({
						name: o.name,
						retired: false,
						id: source ? digest(source, f.id, o.id) : o.id,
					})),
			})),
	};
};

export const mergeTemplate = (
	incoming: TemplateDesign,
	base?: TemplateDesign,
	prior?: TrackerDefinition,
) => {
	const added: string[] = [],
		changed: string[] = [],
		archived: string[] = [],
		local = new Set<string>(),
		conflicts = new Set<string>();
	const pick = <T>(label: string, old: T, mine: T, theirs: T, changes = changed) => {
		if (stableStringify(mine) === stableStringify(theirs)) {
			return mine;
		}
		if (stableStringify(mine) === stableStringify(old)) {
			changes.push(label);
			return theirs;
		}
		local.add(label);
		if (stableStringify(theirs) !== stableStringify(old)) {
			conflicts.add(label);
		}
		return mine;
	};
	const current = prior ? portable(prior) : undefined;
	const fields: TrackerField[] = [];
	for (const field of prior?.fields ?? []) {
		const old = base?.fields.find((f) => f.id === field.id);
		const mine = current?.fields.find((f) => f.id === field.id);
		const next = incoming.fields.find((f) => f.id === field.id);
		if (next && (field.kind !== next.kind || field.maximum !== next.maximum)) {
			conflicts.add(field.name);
			local.add(field.name);
			fields.push(field);
			continue;
		}
		const selected = pick(
			field.name,
			old ?? null,
			mine ?? null,
			next ?? null,
			next ? changed : archived,
		);
		if (!selected) {
			fields.push({ ...field, retired: true });
		} else {
			const removed = field.options.filter(
				(o) => !selected.options.some((item) => item.id === o.id),
			);
			fields.push({
				...selected,
				options: [
					...selected.options,
					...removed.map((o) => ({ id: o.id, name: o.name, retired: true })),
				],
			});
		}
	}
	for (const field of incoming.fields) {
		if (!fields.some((f) => f.id === field.id)) {
			fields.push(field);
			added.push(field.name);
		}
	}
	const design = { ...incoming, fields };
	if (current && base) {
		design.name = pick(current.name, base.name, current.name, incoming.name);
		design.itemName = pick(current.itemName, base.itemName, current.itemName, incoming.itemName);
		design.entryName = pick(
			current.entryName,
			base.entryName,
			current.entryName,
			incoming.entryName,
		);
		design.hintFieldId = pick(
			current.name,
			base.hintFieldId,
			current.hintFieldId,
			incoming.hintFieldId,
		);
		design.map = pick(current.name, !!base.map, !!current.map, !!incoming.map);
		design.revisitFieldId = pick(
			current.name,
			base.revisitFieldId ?? null,
			current.revisitFieldId ?? null,
			incoming.revisitFieldId ?? null,
		);
		const active = fields.filter((f) => !f.retired);
		if (!active.some((f) => f.id === design.hintFieldId)) {
			design.hintFieldId = null;
		}
		if (!active.some((f) => f.id === design.revisitFieldId && f.kind === "boolean")) {
			design.revisitFieldId = null;
		}
		if (!active.some((f) => f.kind === "location")) {
			design.map = false;
		}
	}
	return {
		added,
		design,
		archived,
		local: [...local],
		conflicts: [...conflicts],
		changed: [...new Set(changed)],
	};
};

export const templateCommands = (
	database: DatabaseSession["Service"],
	repository: ApplicationsRepository["Service"],
	admission: AccountAdmission["Service"],
) => {
	const exportTemplate = Effect.fnUntraced(function* (user: CurrentUserValue, id: string) {
		const row = (yield* repository.designAccess(user.id, id))?.definition;
		if (!row || row.retired) {
			return yield* unavailable();
		}
		const source = digest(user.id, id);
		return {
			source,
			example: null,
			dependencies: [],
			design: portable(row, source),
			permissions: { report: false },
		} satisfies TrackerTemplate;
	});
	const review = Effect.fnUntraced(function* (
		user: CurrentUserValue,
		plan: TemplatePlan,
		nonce: string,
	) {
		const { appId, template } = plan;
		const { source, design, permissions } = template;
		const id = appId ?? "app-" + digest(user.id, nonce);
		const app = yield* repository.defaultFor(user.id, id);
		if (
			appId === null
				? !!app
				: !app?.origin || app.origin.source !== source || app.settings?.readOnly || id === user.id
		) {
			return yield* unavailable();
		}
		const trackerId = app?.origin?.trackerId ?? digest("tracker", user.id, nonce);
		const access = yield* repository.designAccess(user.id, trackerId);
		const prior = access?.definition;
		if (app ? !prior || prior.retired : !!prior) {
			return yield* unavailable();
		}
		const ids = { id: trackerId, itemTypeId: prior?.itemTypeId ?? digest("items", user.id, nonce) };
		if (
			design.fields.some((f) => f.retired || f.options.some((o) => o.retired)) ||
			!validDesign({ retired: false, expectedRevision: 0, design: { ...design, ...ids } }, [])
		) {
			return yield* unavailable();
		}
		const summary = mergeTemplate(design, app?.origin?.design, prior);
		const expectedRevision = prior?.revision ?? 0;
		const next = { ...summary.design, ...ids };
		if (
			!Schema.is(TrackerDesign)(next) ||
			!validDesign(
				{ design: next, retired: false, expectedRevision },
				yield* repository.list(user.id),
			)
		) {
			return yield* unavailable();
		}
		const fingerprint =
			nonce +
			"." +
			digest(
				user.id,
				nonce,
				plan,
				app?.revision ?? 0,
				access?.revision ?? 0,
				expectedRevision,
				summary,
			);
		return {
			id,
			app,
			prior,
			origin: { source, design, trackerId, report: permissions.report },
			definition: { ...next, retired: false, revision: expectedRevision + 1 },
			preview: {
				...summary,
				fingerprint,
				endsAccess: !!access?.grant,
				newReport: permissions.report && !app?.origin?.report,
			},
		};
	});
	const previewTemplate = Effect.fnUntraced(function* (user: CurrentUserValue, plan: TemplatePlan) {
		const { preview } = yield* database.transaction(
			review(user, plan, yield* (yield* SecureRandom.SecureRandom).uuidV4()),
		);
		yield* repository.rememberDraft(user.id, "owner", "template", preview.fingerprint);
		return preview;
	});
	const applyTemplate = (user: CurrentUserValue, { plan, fingerprint }: TemplateApproval) =>
		database.transaction(
			Effect.gen(function* () {
				const userId = user.id;
				yield* admission.admitAccount(userId);
				yield* database.acquireUserWriteLock(userId);
				if (
					!fingerprint ||
					!(yield* repository.matchesDraft(userId, "owner", "template", fingerprint))
				) {
					return yield* stale();
				}
				const { id, app, prior, origin, preview, definition } = yield* review(
					user,
					plan,
					fingerprint.split(".")[0] ?? "",
				);
				if (fingerprint !== preview.fingerprint) {
					return yield* stale();
				}
				if (!(yield* repository.defaultFor(userId))) {
					yield* repository.save({ userId, home: [], id: userId, revision: 0, isDefault: true });
				}
				yield* repository.define(userId, definition);
				const selection = ["t:" + definition.id];
				yield* repository.save({
					id,
					userId,
					origin,
					author: "owner",
					isDefault: false,
					revision: (app?.revision ?? 0) + 1,
					...(app && prior
						? {
								home: app.home,
								previousHome: app.home,
								selection: app.selection,
								presentation: app.presentation,
								pinnedActions: app.pinnedActions,
								previousSelection: app.selection,
								previousPresentation: app.presentation,
								previousPinnedActions: app.pinnedActions,
								undoTracker: {
									kind: "change",
									previous: prior,
									...(app.origin ? { origin: app.origin } : {}),
									id: definition.id,
									name: definition.name,
									revision: definition.revision,
								},
							}
						: {
								home: [],
								selection,
								pinnedActions: plan.pin ? selection : [],
								settings: {
									rule: null,
									name: plan.name,
									readOnly: false,
									start: plan.start,
									theme: plan.theme,
								},
							}),
				});
				yield* repository.rememberDraft(userId, "owner", "template", "");
				yield* publishDerivedDataUpdated(userId).pipe(
					Effect.provideService(DatabaseSession, database),
				);
				return { id };
			}),
		);
	return { applyTemplate, exportTemplate, previewTemplate };
};
