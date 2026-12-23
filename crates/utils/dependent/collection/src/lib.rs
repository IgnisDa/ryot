use std::{collections::HashSet, sync::Arc};

use anyhow::{Result, anyhow, bail};
use background_models::{ApplicationJob, LpApplicationJob};
use chrono::Utc;
use common_models::{
    ChangeCollectionToEntitiesInput, DefaultCollection, EntityToCollectionInput,
    ReorderCollectionEntityInput, StringIdObject,
};
use common_utils::ryot_log;
use database_models::{
    collection, collection_to_entity,
    prelude::{Collection, CollectionToEntity, UserToEntity},
    user_to_entity,
};
use database_utils::server_key_validation_guard;
use dependent_core_utils::is_server_key_validated;
use dependent_utility_utils::{
    associate_user_with_entity, expire_entity_details_cache, expire_user_collection_contents_cache,
    expire_user_collections_list_cache,
};
use enum_models::EntityLot;
use futures::try_join;
use itertools::Itertools;
use media_models::CreateOrUpdateCollectionInput;
use rust_decimal::{Decimal, dec};
use sea_orm::{
    ActiveModelTrait, ActiveValue, ColumnTrait, EntityTrait, FromQueryResult, IntoActiveModel,
    Iterable, PaginatorTrait, QueryFilter, QueryOrder, QuerySelect, TransactionTrait,
    prelude::Expr, sea_query::OnConflict,
};
use supporting_service::SupportingService;
use uuid::Uuid;

#[derive(FromQueryResult)]
struct CollectionEntityRank {
    id: Uuid,
    rank: Decimal,
    entity_id: String,
}

pub async fn is_collection_member(
    user_id: &str,
    collection_id: &str,
    ss: &Arc<SupportingService>,
) -> Result<bool> {
    let count = UserToEntity::find()
        .filter(user_to_entity::Column::UserId.eq(user_id))
        .filter(user_to_entity::Column::CollectionId.eq(collection_id))
        .count(&ss.db)
        .await?;
    Ok(count > 0)
}

async fn add_single_entity_to_collection(
    user_id: &String,
    entity: &EntityToCollectionInput,
    collection_name: &String,
    creator_user_id: &String,
    ss: &Arc<SupportingService>,
) -> Result<bool> {
    let collection = Collection::find()
        .inner_join(UserToEntity)
        .filter(user_to_entity::Column::UserId.eq(user_id))
        .filter(collection::Column::UserId.eq(creator_user_id))
        .filter(collection::Column::Name.eq(collection_name))
        .one(&ss.db)
        .await?
        .ok_or_else(|| anyhow!("Collection not found"))?;
    let mut updated = collection.into_active_model();
    updated.last_updated_on = ActiveValue::Set(Utc::now());
    let collection = updated.update(&ss.db).await?;
    let resp = match CollectionToEntity::find()
        .filter(collection_to_entity::Column::CollectionId.eq(collection.id.clone()))
        .filter(collection_to_entity::Column::EntityId.eq(entity.entity_id.clone()))
        .filter(collection_to_entity::Column::EntityLot.eq(entity.entity_lot))
        .one(&ss.db)
        .await?
    {
        Some(etc) => {
            let mut to_update = etc.into_active_model();
            to_update.last_updated_on = ActiveValue::Set(Utc::now());
            to_update.information = ActiveValue::Set(entity.information.clone());
            to_update.update(&ss.db).await?
        }
        None => {
            let min_rank = CollectionToEntity::find()
                .filter(collection_to_entity::Column::CollectionId.eq(&collection.id))
                .select_only()
                .column_as(collection_to_entity::Column::Rank.min(), "min_rank")
                .into_tuple::<Option<Decimal>>()
                .one(&ss.db)
                .await?
                .flatten()
                .unwrap_or_else(|| dec!(1));

            let new_rank = min_rank - dec!(1);

            let mut created_collection = collection_to_entity::ActiveModel {
                rank: ActiveValue::Set(new_rank),
                collection_id: ActiveValue::Set(collection.id.clone()),
                information: ActiveValue::Set(entity.information.clone()),
                ..Default::default()
            };
            let id = entity.entity_id.clone();
            macro_rules! set_collection_id {
                ($field:ident) => {
                    created_collection.$field = ActiveValue::Set(Some(id))
                };
            }
            match entity.entity_lot {
                EntityLot::Person => set_collection_id!(person_id),
                EntityLot::Workout => set_collection_id!(workout_id),
                EntityLot::Metadata => set_collection_id!(metadata_id),
                EntityLot::Exercise => set_collection_id!(exercise_id),
                EntityLot::MetadataGroup => set_collection_id!(metadata_group_id),
                EntityLot::WorkoutTemplate => set_collection_id!(workout_template_id),
                EntityLot::Genre
                | EntityLot::Review
                | EntityLot::Collection
                | EntityLot::UserMeasurement => {
                    unreachable!()
                }
            }
            let created = created_collection.insert(&ss.db).await?;
            ryot_log!(debug, "Created collection to entity: {:?}", created);

            created
        }
    };
    try_join!(
        associate_user_with_entity(user_id, &entity.entity_id, entity.entity_lot, ss),
        expire_user_collection_contents_cache(user_id, &collection.id, ss),
        ss.perform_application_job(ApplicationJob::Lp(
            LpApplicationJob::HandleEntityAddedToCollectionEvent(resp.id),
        ))
    )?;
    Ok(true)
}

pub async fn add_entities_to_collection(
    user_id: &String,
    input: ChangeCollectionToEntitiesInput,
    ss: &Arc<SupportingService>,
) -> Result<bool> {
    for entity in &input.entities {
        add_single_entity_to_collection(
            user_id,
            entity,
            &input.collection_name,
            &input.creator_user_id,
            ss,
        )
        .await?;
    }
    Ok(true)
}

pub async fn create_or_update_collection(
    user_id: &String,
    ss: &Arc<SupportingService>,
    input: CreateOrUpdateCollectionInput,
) -> Result<StringIdObject> {
    ryot_log!(debug, "Creating or updating collection: {:?}", input);
    let txn = ss.db.begin().await?;
    let meta = Collection::find()
        .filter(collection::Column::Name.eq(input.name.clone()))
        .filter(collection::Column::UserId.eq(user_id))
        .one(&txn)
        .await?;
    let mut new_name = input.name.clone();
    let mut collaborators_to_expire_cache: Option<HashSet<String>> = None;
    let created = match meta {
        Some(m) if input.update_id.is_none() => m.id,
        _ => {
            let id = match input.update_id {
                None => ActiveValue::NotSet,
                Some(i) => {
                    let Some(already) = Collection::find_by_id(i.clone())
                        .filter(collection::Column::UserId.eq(user_id))
                        .one(&txn)
                        .await?
                    else {
                        bail!("Collection not found");
                    };
                    if DefaultCollection::iter()
                        .map(|s| s.to_string())
                        .collect_vec()
                        .contains(&already.name)
                    {
                        new_name = already.name;
                    }
                    ActiveValue::Unchanged(i.clone())
                }
            };
            let col = collection::ActiveModel {
                id,
                name: ActiveValue::Set(new_name),
                user_id: ActiveValue::Set(user_id.to_owned()),
                last_updated_on: ActiveValue::Set(Utc::now()),
                description: ActiveValue::Set(input.description),
                information_template: ActiveValue::Set(input.information_template),
                ..Default::default()
            };
            let inserted = col
                .save(&txn)
                .await
                .map_err(|_| anyhow!("There was an error creating the collection"))?;
            let id = inserted.id.unwrap();
            let result = UserToEntity::delete_many()
                .filter(user_to_entity::Column::CollectionId.eq(&id))
                .exec(&txn)
                .await?;
            ryot_log!(debug, "Deleted old user to entity: {:?}", result);
            let mut collaborators = HashSet::from([user_id.to_owned()]);
            if let Some(input_collaborators) = input.collaborators {
                collaborators.extend(input_collaborators);
            }
            ryot_log!(debug, "Collaborators: {:?}", collaborators);
            collaborators_to_expire_cache = Some(collaborators.clone());
            for c in collaborators {
                UserToEntity::insert(user_to_entity::ActiveModel {
                    user_id: ActiveValue::Set(c.clone()),
                    last_updated_on: ActiveValue::Set(Utc::now()),
                    collection_id: ActiveValue::Set(Some(id.clone())),
                    collection_extra_information: match &c == user_id {
                        true => ActiveValue::Set(input.extra_information.clone()),
                        _ => Default::default(),
                    },
                    ..Default::default()
                })
                .on_conflict(
                    OnConflict::new()
                        .exprs([
                            Expr::col(user_to_entity::Column::UserId),
                            Expr::col(user_to_entity::Column::CollectionId),
                        ])
                        .update_columns([
                            user_to_entity::Column::CollectionExtraInformation,
                            user_to_entity::Column::LastUpdatedOn,
                        ])
                        .to_owned(),
                )
                .exec_without_returning(&txn)
                .await?;
            }
            id
        }
    };
    txn.commit().await?;

    if let Some(collaborators) = collaborators_to_expire_cache {
        for c in &collaborators {
            expire_user_collections_list_cache(c, ss).await?;
        }
    }
    Ok(StringIdObject { id: created })
}

async fn remove_single_entity_from_collection(
    user_id: &String,
    entity: &EntityToCollectionInput,
    collection_name: &String,
    creator_user_id: &String,
    ss: &Arc<SupportingService>,
) -> Result<bool> {
    let Some(collect) = Collection::find()
        .filter(collection::Column::Name.eq(collection_name))
        .filter(collection::Column::UserId.eq(creator_user_id))
        .one(&ss.db)
        .await?
    else {
        bail!("Collection not found");
    };
    if !is_collection_member(user_id, &collect.id, ss).await? {
        bail!("Collection not found");
    }
    CollectionToEntity::delete_many()
        .filter(collection_to_entity::Column::CollectionId.eq(collect.id.clone()))
        .filter(collection_to_entity::Column::EntityId.eq(entity.entity_id.clone()))
        .filter(collection_to_entity::Column::EntityLot.eq(entity.entity_lot))
        .exec(&ss.db)
        .await?;
    if entity.entity_lot != EntityLot::Workout && entity.entity_lot != EntityLot::WorkoutTemplate {
        associate_user_with_entity(user_id, &entity.entity_id, entity.entity_lot, ss)
            .await
            .ok();
    }
    try_join!(
        expire_user_collections_list_cache(user_id, ss),
        expire_user_collection_contents_cache(user_id, &collect.id, ss),
        expire_entity_details_cache(user_id, &entity.entity_id, entity.entity_lot, ss),
    )?;
    Ok(true)
}

pub async fn remove_entities_from_collection(
    user_id: &String,
    input: ChangeCollectionToEntitiesInput,
    ss: &Arc<SupportingService>,
) -> Result<bool> {
    for entity in &input.entities {
        remove_single_entity_from_collection(
            user_id,
            entity,
            &input.collection_name,
            &input.creator_user_id,
            ss,
        )
        .await?;
    }
    Ok(true)
}

pub async fn reorder_collection_entity(
    user_id: &String,
    input: ReorderCollectionEntityInput,
    ss: &Arc<SupportingService>,
) -> Result<bool> {
    server_key_validation_guard(is_server_key_validated(ss).await?).await?;

    let collection = Collection::find()
        .filter(collection::Column::Name.eq(&input.collection_name))
        .filter(collection::Column::UserId.eq(user_id))
        .one(&ss.db)
        .await?;

    let collection = match collection {
        Some(c) => c,
        None => bail!("Collection not found"),
    };

    let all_entities = CollectionToEntity::find()
        .filter(collection_to_entity::Column::CollectionId.eq(&collection.id))
        .select_only()
        .column(collection_to_entity::Column::Id)
        .column(collection_to_entity::Column::EntityId)
        .column(collection_to_entity::Column::Rank)
        .order_by_asc(collection_to_entity::Column::Rank)
        .into_model::<CollectionEntityRank>()
        .all(&ss.db)
        .await?;

    if all_entities.is_empty() {
        bail!("Collection is empty");
    }

    if input.new_position < 1 || input.new_position > all_entities.len() {
        bail!(
            "Invalid position: must be between 1 and {}",
            all_entities.len()
        );
    }

    let entity_to_reorder = all_entities.iter().find(|e| e.entity_id == input.entity_id);

    let entity_to_reorder = match entity_to_reorder {
        Some(e) => e,
        None => bail!("Entity not found in collection"),
    };

    let new_rank = if input.new_position == 1 {
        let min_rank = all_entities.first().unwrap().rank;
        min_rank - dec!(1)
    } else if input.new_position == all_entities.len() {
        let max_rank = all_entities.last().unwrap().rank;
        max_rank + dec!(1)
    } else {
        let prev_rank = all_entities[input.new_position - 1].rank;
        let next_rank = all_entities[input.new_position].rank;
        (prev_rank + next_rank) / dec!(2)
    };

    ryot_log!(
        debug,
        "Reordering entity {} to position {} with new rank {}",
        entity_to_reorder.entity_id,
        input.new_position,
        new_rank
    );

    CollectionToEntity::update_many()
        .filter(collection_to_entity::Column::Id.eq(entity_to_reorder.id))
        .col_expr(collection_to_entity::Column::Rank, Expr::value(new_rank))
        .exec(&ss.db)
        .await?;

    expire_user_collection_contents_cache(user_id, &collection.id, ss).await?;

    Ok(true)
}
