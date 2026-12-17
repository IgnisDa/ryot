use async_graphql::{Context, Object, Result};
use common_models::PresignedPutUrlResponse;
use file_storage_service::{
    delete_object, get_presigned_user_download_url, get_presigned_user_upload,
};
use traits::GraphqlDependencyInjector;

#[derive(Default)]
pub struct FileStorageQueryResolver;

impl GraphqlDependencyInjector for FileStorageQueryResolver {}

#[Object]
impl FileStorageQueryResolver {
    /// Get a presigned URL (valid for 90 minutes) for a given key.
    async fn get_presigned_s3_url(&self, gql_ctx: &Context<'_>, key: String) -> Result<String> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(get_presigned_user_download_url(service, &user_id, key).await?)
    }
}

#[derive(Default)]
pub struct FileStorageMutationResolver;

impl GraphqlDependencyInjector for FileStorageMutationResolver {
    fn is_mutation(&self) -> bool {
        true
    }
}

#[Object]
impl FileStorageMutationResolver {
    /// Get a presigned URL (valid for 10 minutes) for uploads under a prefix.
    async fn presigned_put_s3_url(
        &self,
        gql_ctx: &Context<'_>,
        prefix: String,
    ) -> Result<PresignedPutUrlResponse> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        let (key, upload_url) = get_presigned_user_upload(service, &user_id, prefix).await?;
        Ok(PresignedPutUrlResponse { upload_url, key })
    }

    /// Delete an S3 object by the given key.
    async fn delete_s3_object(&self, gql_ctx: &Context<'_>, key: String) -> Result<bool> {
        let (service, user_id) = self.dependency_and_user(gql_ctx).await?;
        Ok(delete_object(service, &user_id, key).await?)
    }
}
