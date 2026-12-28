use std::collections::HashMap;

use sea_orm::DatabaseConnection;

use crate::infra::error::DbResult;
use crate::storage::export_social_util::{
    format_label, format_platform, map_in_app_publish_targets, missing_social_fields,
};
use crate::storage::repository::export_publish_repository::{
    ClipperExportPublishRecord, ExportPublishRepository,
};
use crate::storage::repository::export_repository::ExportRepository;
use crate::storage::repository::owner_repository::OwnerRepository;
use crate::storage::repository::project_repository::ProjectRepository;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipperExportMapItem {
    pub id: String,
    pub project_id: String,
    pub project_name: String,
    pub clipper_owner_id: Option<String>,
    pub clipper_owner_name: Option<String>,
    pub clip_index: i32,
    pub format_id: String,
    pub platform: String,
    pub format_label: String,
    pub file_name: String,
    pub relative_path: String,
    pub width: i32,
    pub height: i32,
    pub file_size: i64,
    pub clip_start_sec: Option<f64>,
    pub clip_end_sec: Option<f64>,
    pub exported_at: String,
    pub transcript_plain: String,
    pub transcript_timestamped: String,
    pub social_title: String,
    pub social_short_description: String,
    pub social_description: String,
    pub social_description_timestamped: String,
    pub social_hashtags: String,
    pub created_at: String,
    pub updated_at: String,
    pub missing_fields: Vec<String>,
    pub has_transcript: bool,
    /// Latest publish record per platform.
    pub publishes: Vec<ClipperExportPublishRecord>,
    pub is_published: bool,
}

pub struct ExportMapRepository;

impl ExportMapRepository {
    pub async fn list_all(
        database: &DatabaseConnection,
        project_id: Option<&str>,
    ) -> DbResult<Vec<ClipperExportMapItem>> {
        let exports = ExportRepository::list_all(database, project_id).await?;

        let project_summaries =
            ProjectRepository::list_summaries(database, Some("clipper")).await?;
        let project_names: HashMap<String, String> = project_summaries
            .into_iter()
            .map(|summary| (summary.id, summary.name))
            .collect();
        let project_owner_map = OwnerRepository::project_owner_map(database).await?;
        let owner_names = OwnerRepository::owner_names_by_id(database).await?;

        let export_ids: Vec<String> = exports.iter().map(|row| row.id.clone()).collect();
        let publish_rows = ExportPublishRepository::latest_by_export_ids(database, &export_ids)
            .await
            .unwrap_or_else(|error| {
                log::warn!("export map: publish status lookup failed: {error}");
                vec![]
            });
        let mut publishes_by_export: HashMap<String, Vec<ClipperExportPublishRecord>> =
            HashMap::new();
        for row in publish_rows {
            publishes_by_export
                .entry(row.export_id.clone())
                .or_default()
                .push(row);
        }

        Ok(exports
            .into_iter()
            .map(|record| {
                let platform = format_platform(&record.format_id).to_string();
                let publishes = publishes_by_export.remove(&record.id).unwrap_or_default();
                let is_published = export_is_map_published(&record.format_id, &publishes);
                let project_name = project_names
                    .get(&record.project_id)
                    .cloned()
                    .unwrap_or_else(|| record.project_id.clone());
                let clipper_owner_id = project_owner_map.get(&record.project_id).cloned();
                let clipper_owner_name = clipper_owner_id
                    .as_ref()
                    .and_then(|owner_id| owner_names.get(owner_id).cloned());
                let missing_fields = missing_social_fields(&record);
                let has_transcript = !record.transcript_plain.trim().is_empty();

                let format_label_str = format_label(&record.format_id).to_string();

                ClipperExportMapItem {
                    id: record.id,
                    project_id: record.project_id,
                    project_name,
                    clipper_owner_id,
                    clipper_owner_name,
                    clip_index: record.clip_index,
                    format_id: record.format_id,
                    platform,
                    format_label: format_label_str,
                    file_name: record.file_name,
                    relative_path: record.relative_path,
                    width: record.width,
                    height: record.height,
                    file_size: record.file_size,
                    clip_start_sec: record.clip_start_sec,
                    clip_end_sec: record.clip_end_sec,
                    exported_at: record.exported_at,
                    transcript_plain: record.transcript_plain,
                    transcript_timestamped: record.transcript_timestamped,
                    social_title: record.social_title,
                    social_short_description: record.social_short_description,
                    social_description: record.social_description,
                    social_description_timestamped: record.social_description_timestamped,
                    social_hashtags: record.social_hashtags,
                    created_at: record.created_at,
                    updated_at: record.updated_at,
                    missing_fields,
                    has_transcript,
                    publishes,
                    is_published,
                }
            })
            .collect())
    }
}

fn export_is_map_published(format_id: &str, publishes: &[ClipperExportPublishRecord]) -> bool {
    let targets = map_in_app_publish_targets(format_id);
    !targets.is_empty()
        && targets.iter().all(|platform| {
            publishes
                .iter()
                .any(|row| row.platform == *platform && row.status == "succeeded")
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn publish(platform: &str, status: &str) -> ClipperExportPublishRecord {
        ClipperExportPublishRecord {
            id: platform.to_string(),
            export_id: "export-1".to_string(),
            platform: platform.to_string(),
            status: status.to_string(),
            job_id: None,
            external_id: None,
            watch_url: None,
            error_message: None,
            published_at: None,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn export_is_published_once_every_available_target_succeeded() {
        let youtube = publish("youtube", "succeeded");
        assert!(export_is_map_published("youtube", &[youtube.clone()]));
        assert!(!export_is_map_published("vertical-short", &[youtube]));
        assert!(export_is_map_published("twitter", &[publish("x", "succeeded")]));
        assert!(!export_is_map_published("twitter", &[publish("x", "pending")]));
        assert!(!export_is_map_published("instagram", &[]));
    }
}
