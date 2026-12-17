//! Main-window catalog commands. Requests are strict typed selections, never URLs.

use piui_nano::cloud::catalog::{
    NanoCloudAgentV1, NanoCloudCatalogAnswerV1, NanoCloudScheduleV1, NanoCloudSchedulesAnswerV2,
    NanoCloudSchedulesAnswerV3, NanoCloudSkillV1, NanoCloudTaskV1,
};
use piui_nano::cloud::{
    NanoCloudErrorV1, NanoCloudRichErrorV1, NanoCloudSendAnswerV2, NanoCloudSendRichAnswerV1,
};
use serde_json::Value;
use std::sync::Arc;
use tauri::State;

use super::{NanoHost, decode};

#[tauri::command]
pub async fn nano_cloud_agents_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudCatalogAnswerV1<NanoCloudAgentV1>, NanoCloudErrorV1> {
    let request = decode(request)?;
    host.cloud_host()?.cloud.agents(request).await
}

#[tauri::command]
pub async fn nano_cloud_skills_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudCatalogAnswerV1<NanoCloudSkillV1>, NanoCloudErrorV1> {
    let request = decode(request)?;
    host.cloud_host()?.cloud.skills(request).await
}

#[tauri::command]
pub async fn nano_cloud_tasks_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudCatalogAnswerV1<NanoCloudTaskV1>, NanoCloudErrorV1> {
    let request = decode(request)?;
    host.cloud_host()?.cloud.tasks(request).await
}

#[tauri::command]
pub async fn nano_cloud_schedules_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudCatalogAnswerV1<NanoCloudScheduleV1>, NanoCloudErrorV1> {
    let request = decode(request)?;
    host.cloud_host()?.cloud.schedules(request).await
}

#[tauri::command]
pub async fn nano_cloud_schedules_v2(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudSchedulesAnswerV2, NanoCloudErrorV1> {
    let request = decode(request)?;
    host.cloud_host()?.cloud.schedules_v2(request).await
}

#[tauri::command]
pub async fn nano_cloud_schedules_v3(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudSchedulesAnswerV3, NanoCloudErrorV1> {
    let request = decode(request)?;
    host.cloud_host()?.cloud.schedules_v3(request).await
}

#[tauri::command]
pub async fn nano_cloud_send_agent_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudSendAnswerV2, NanoCloudErrorV1> {
    let request = decode(request)?;
    host.cloud_host()?.cloud.send_agent(request).await
}

#[tauri::command]
pub async fn nano_cloud_send_agent_rich_v1(
    host: State<'_, Arc<NanoHost>>,
    request: Option<Value>,
) -> Result<NanoCloudSendRichAnswerV1, NanoCloudRichErrorV1> {
    let request = decode(request)?;
    host.cloud_host()?.cloud.send_agent_rich(request).await
}
