import {
	CollectionContentsDocument,
	CreateOrUpdateCollectionDocument,
	CreateOrUpdateReviewDocument,
	CreateReviewCommentDocument,
	EntityLot,
	Visibility,
} from "@ryot/generated/graphql/backend/graphql";
import {
	getGraphqlClient,
	getUserCollectionsList,
	registerAdminUser,
	registerTestUser,
} from "src/utils";
import { expect, it } from "vitest";

it("shows shared collection names only to the account itself and admins", async () => {
	const url = process.env.API_BASE_URL as string;
	const client = getGraphqlClient(url);
	const [adminKey, adminId] = await registerAdminUser(url);
	const [ownerKey, ownerId] = await registerTestUser(url);
	const [memberKey, memberId] = await registerTestUser(url);
	const headers = (key: string) => ({ Authorization: `Bearer ${key}` });
	const { createOrUpdateCollection } = await client.request(
		CreateOrUpdateCollectionDocument,
		{ input: { name: "Reading club", collaborators: [memberId, adminId] } },
		headers(ownerKey),
	);
	const collectionId = createOrUpdateCollection.id;
	const { createOrUpdateReview } = await client.request(
		CreateOrUpdateReviewDocument,
		{
			input: {
				entityId: collectionId,
				text: "Shared reading list",
				visibility: Visibility.Public,
				entityLot: EntityLot.Collection,
			},
		},
		headers(ownerKey),
	);
	await client.request(
		CreateReviewCommentDocument,
		{ input: { text: "Comment", reviewId: createOrUpdateReview.id } },
		headers(ownerKey),
	);

	const read = async (key: string) => {
		const collections = await getUserCollectionsList(url, key);
		const collection = collections.find((item) => item.id === collectionId);
		if (!collection) throw new Error("Expected a shared collection");
		const { collectionContents } = await client.request(
			CollectionContentsDocument,
			{ input: { collectionId } },
			headers(key),
		);
		const { user, reviews } = collectionContents.response;
		const names = new Map(
			collection.collaborators.map(({ collaborator }) => [
				collaborator.id,
				collaborator.name,
			]),
		);
		expect(user.name).toBe(collection.creator.name);
		expect(reviews[0].postedBy.name).toBe(user.name);
		expect(reviews[0].comments[0].user.name).toBe(user.name);
		expect(names.get(ownerId)).toBe(user.name);
		return names;
	};

	const admin = await read(adminKey);
	const owner = await read(ownerKey);
	expect(admin.get(ownerId)).not.toBe(ownerId);
	expect(admin.get(memberId)).not.toBe(memberId);
	expect(owner.get(ownerId)).toBe(admin.get(ownerId));
	expect(owner.get(memberId)).toBe(memberId);
	for (let attempt = 0; attempt < 2; attempt++) {
		const member = await read(memberKey);
		expect(member.get(ownerId)).toBe(ownerId);
		expect(member.get(adminId)).toBe(adminId);
		expect(member.get(memberId)).toBe(admin.get(memberId));
	}
});
