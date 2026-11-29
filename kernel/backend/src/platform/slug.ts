import { sql, type SQLWrapper } from "drizzle-orm";

// Entity name lookups compare this against slugify from @ryot-app/ts-utils/slug, so the two must agree.
export const slugSql = (value: SQLWrapper) =>
	sql`btrim(regexp_replace(regexp_replace(regexp_replace(lower(replace(${value}, '_', '-')), '\\s+', '-', 'g'), '[^a-z0-9-]', '', 'g'), '-+', '-', 'g'), '-')`;
