/** The one-time token an emailed or shared link carries in its address. */
export const linkTokenSearch = (search: Readonly<Record<string, unknown>>) => ({
	token:
		typeof search["token"] === "string" && search["token"] !== "" ? search["token"] : undefined,
});
