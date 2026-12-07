use std::collections::HashSet;

use async_graphql::{InputObject, OneofObject, SimpleObject};
use common_models::StringIdAndNamedObject;
use enum_models::{ImportSource, SeenState, Visibility};
use rust_decimal::Decimal;
use schematic::Schematic;
use sea_orm::{FromJsonQueryResult, prelude::DateTimeUtc};
use serde::{Deserialize, Serialize};
use serde_with::skip_serializing_none;

/// A specific instance when an entity was seen.
#[skip_serializing_none]
#[derive(Debug, Serialize, Deserialize, Clone, Default, Schematic)]
#[serde(rename_all = "snake_case")]
pub struct ImportOrExportMetadataItemSeen {
    /// The state of the media item.
    pub state: Option<SeenState>,
    /// The progress of media done. If none, it is considered as done.
    pub progress: Option<Decimal>,
    /// The timestamp when finished watching.
    pub ended_on: Option<DateTimeUtc>,
    /// The timestamp when started watching.
    pub started_on: Option<DateTimeUtc>,
    /// If for a show, the season which was seen.
    pub show_season_number: Option<i32>,
    /// If for a manga, the volume which was seen.
    pub manga_volume_number: Option<i32>,
    /// If for a show, the episode which was seen.
    pub show_episode_number: Option<i32>,
    /// If for an anime, the episode which was seen.
    pub anime_episode_number: Option<i32>,
    /// The amount of time (in seconds) spent consuming the item manually.
    pub manual_time_spent: Option<Decimal>,
    /// If for a podcast, the episode which was seen.
    pub podcast_episode_number: Option<i32>,
    /// If for a manga, the chapter which was seen.
    pub manga_chapter_number: Option<Decimal>,
    /// The providers this item was consumed on.
    pub providers_consumed_on: Option<Vec<String>>,
}

/// Review data associated to a rating.
#[skip_serializing_none]
#[derive(Debug, Serialize, Deserialize, Clone, Default, Schematic)]
#[serde(rename_all = "snake_case")]
pub struct ImportOrExportItemReview {
    /// Actual text for the review.
    pub text: Option<String>,
    /// Whether to mark the review as a spoiler. Defaults to false.
    pub spoiler: Option<bool>,
    /// The date the review was posted.
    pub date: Option<DateTimeUtc>,
    /// The visibility set by the user.
    pub visibility: Option<Visibility>,
}

/// Comments left in replies to posted reviews.
#[skip_serializing_none]
#[derive(
    Eq,
    Clone,
    Debug,
    Default,
    Schematic,
    PartialEq,
    Serialize,
    Deserialize,
    SimpleObject,
    FromJsonQueryResult,
)]
#[serde(rename_all = "snake_case")]
pub struct ImportOrExportItemReviewComment {
    pub id: String,
    pub text: String,
    pub created_on: DateTimeUtc,
    /// The user ids of all those who liked it.
    pub liked_by: HashSet<String>,
    pub user: StringIdAndNamedObject,
}

/// A rating given to an entity.
#[skip_serializing_none]
#[derive(Debug, Serialize, Deserialize, Clone, Default, Schematic)]
#[serde(rename_all = "snake_case")]
pub struct ImportOrExportItemRating {
    /// The score of the review.
    pub rating: Option<Decimal>,
    /// If for a show, the season for which this review was for.
    pub show_season_number: Option<i32>,
    /// If for a show, the episode for which this review was for.
    pub show_episode_number: Option<i32>,
    /// If for an anime, the episode for which this review was for.
    pub anime_episode_number: Option<i32>,
    /// If for a podcast, the episode for which this review was for.
    pub podcast_episode_number: Option<i32>,
    /// If for a manga, the chapter for which this review was for.
    pub manga_chapter_number: Option<Decimal>,
    /// Data about the review.
    pub review: Option<ImportOrExportItemReview>,
    /// The comments attached to this review.
    pub comments: Option<Vec<ImportOrExportItemReviewComment>>,
}

#[derive(Debug, InputObject, Serialize, Deserialize, Clone)]
pub struct DeployGenericCsvImportInput {
    /// The file path of the uploaded CSV export file.
    pub csv_path: String,
}

#[derive(Debug, InputObject, Serialize, Deserialize, Clone)]
pub struct DeployTraktImportListInput {
    /// The public url of the list in Trakt.
    pub url: String,
    /// The name of the collection to import into.
    pub collection: String,
}

#[derive(Debug, Serialize, Deserialize, OneofObject, Clone)]
pub enum DeployTraktImportInput {
    /// Import from a public Trakt user.
    User(String),
    /// Import from a public Trakt list.
    List(DeployTraktImportListInput),
    /// Import from a Trakt data export.
    Export(DeployPathImportInput),
}

#[derive(Debug, InputObject, Serialize, Deserialize, Clone)]
pub struct DeployMovaryImportInput {
    /// The file path of the uploaded CSV history file.
    pub history: String,
    /// The file path of the uploaded CSV ratings file.
    pub ratings: String,
    /// The file path of the uploaded CSV watchlist file.
    pub watchlist: String,
}

#[derive(Debug, InputObject, Serialize, Deserialize, Clone)]
pub struct DeployMalImportInput {
    /// The anime export file path (uploaded via temporary upload).
    pub anime_path: Option<String>,
    /// The manga export file path (uploaded via temporary upload).
    pub manga_path: Option<String>,
}

#[derive(Debug, InputObject, Serialize, Deserialize, Clone)]
pub struct DeployStrongAppImportInput {
    pub data_export_path: Option<String>,
    pub measurements_zip_path: Option<String>,
}

#[derive(Debug, InputObject, Serialize, Deserialize, Clone)]
pub struct DeployIgdbImportInput {
    /// The path to the CSV file in the local file system.
    pub csv_path: String,
    pub collection: String,
}

#[derive(Debug, InputObject, Serialize, Deserialize, Clone)]
pub struct DeployPathImportInput {
    /// The path of the uploaded artifact.
    pub export_path: String,
}

#[derive(Debug, InputObject, Serialize, Deserialize, Clone)]
pub struct DeployNetflixImportInput {
    pub input: DeployPathImportInput,
    /// Optional profile name to filter the import by.
    pub profile_name: Option<String>,
}

#[derive(Debug, InputObject, Serialize, Deserialize, Clone)]
pub struct DeployUrlAndKeyImportInput {
    pub api_url: String,
    pub api_key: String,
    pub allow_insecure_connections: Option<bool>,
}

#[derive(Debug, InputObject, Serialize, Deserialize, Clone)]
pub struct DeployJellyfinImportInput {
    pub api_url: String,
    pub username: String,
    pub password: Option<String>,
    pub allow_insecure_connections: Option<bool>,
}

#[derive(Debug, InputObject, Serialize, Deserialize, Clone)]
pub struct DeployImportJobInput {
    pub source: ImportSource,
    pub mal: Option<DeployMalImportInput>,
    pub path: Option<DeployPathImportInput>,
    pub igdb: Option<DeployIgdbImportInput>,
    pub trakt: Option<DeployTraktImportInput>,
    pub movary: Option<DeployMovaryImportInput>,
    pub netflix: Option<DeployNetflixImportInput>,
    pub jellyfin: Option<DeployJellyfinImportInput>,
    pub strong_app: Option<DeployStrongAppImportInput>,
    pub url_and_key: Option<DeployUrlAndKeyImportInput>,
    pub generic_csv: Option<DeployGenericCsvImportInput>,
}

impl DeployImportJobInput {
    pub fn uploaded_file_paths(&self) -> Vec<String> {
        let mut paths = vec![];
        if let Some(mal) = &self.mal {
            paths.extend(mal.anime_path.clone());
            paths.extend(mal.manga_path.clone());
        }
        if let Some(path) = &self.path {
            paths.push(path.export_path.clone());
        }
        if let Some(igdb) = &self.igdb {
            paths.push(igdb.csv_path.clone());
        }
        if let Some(DeployTraktImportInput::Export(export)) = &self.trakt {
            paths.push(export.export_path.clone());
        }
        if let Some(movary) = &self.movary {
            paths.push(movary.history.clone());
            paths.push(movary.ratings.clone());
            paths.push(movary.watchlist.clone());
        }
        if let Some(netflix) = &self.netflix {
            paths.push(netflix.input.export_path.clone());
        }
        if let Some(strong_app) = &self.strong_app {
            paths.extend(strong_app.data_export_path.clone());
            paths.extend(strong_app.measurements_zip_path.clone());
        }
        if let Some(generic_csv) = &self.generic_csv {
            paths.push(generic_csv.csv_path.clone());
        }
        paths
    }
}
