import { z } from "zod";
import { getProKeyVerifier } from "~/lib/config.server";
import type { Route } from "./+types/api.pro-key.verify";

const responseHeaders = { "Cache-Control": "no-store" };

const expirySchema = z
	.string()
	.optional()
	.transform((value, ctx) => {
		if (value === undefined) return undefined;
		const date = new Date(`${value}T00:00:00.000Z`);
		const isCalendarDate =
			/^\d{4}-\d{2}-\d{2}$/.test(value) &&
			!Number.isNaN(date.getTime()) &&
			date.toISOString().slice(0, 10) === value;
		if (!isCalendarDate) {
			ctx.addIssue({ code: "custom", message: "Invalid expiry" });
			return z.NEVER;
		}
		return date.toISOString();
	});

const unavailable = () =>
	new Response(null, { status: 503, headers: responseHeaders });

const methodNotAllowed = () =>
	new Response(null, {
		status: 405,
		headers: { ...responseHeaders, Allow: "POST" },
	});

export const loader = () => methodNotAllowed();

export const action = async ({ request }: Route.ActionArgs) => {
	if (request.method !== "POST") return methodNotAllowed();

	const key = request.headers
		.get("authorization")
		?.match(/^Bearer (\S{1,4096})$/i)?.[1];
	if (key === undefined)
		return new Response(null, { status: 400, headers: responseHeaders });

	try {
		const client = getProKeyVerifier();
		if (client === undefined) return unavailable();

		const { data } = await client.keys.verifyKey({ key });
		if (!data.valid)
			return Response.json({ valid: false }, { headers: responseHeaders });

		const expiry = expirySchema.safeParse(data.meta?.expiry);
		if (!expiry.success) return unavailable();

		return Response.json(
			{ valid: true, expiry: expiry.data },
			{ headers: responseHeaders },
		);
	} catch (error) {
		console.error("Pro key verification failed:", error);
		return unavailable();
	}
};
