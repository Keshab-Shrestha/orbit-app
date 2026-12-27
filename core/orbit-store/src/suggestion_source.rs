use crate::{Error, Result, validate};
use serde::{Deserialize, Serialize};

/// Evidence captured by Orbit when a suggestion is created. Older rows have no reference.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SuggestionSource {
    pub thread_id: String,
    pub title: Option<String>,
    pub environment_id: Option<String>,
    pub task_run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task_id: Option<String>,
}

impl SuggestionSource {
    pub(crate) fn encode(&self) -> Result<String> {
        validate::line("threadId", &self.thread_id, 512)?;
        if let Some(title) = &self.title {
            validate::line("title", title, validate::CHAT_TITLE_MAX)?;
        }
        if let Some(environment) = &self.environment_id {
            validate::line("environmentId", environment, 512)?;
        }
        if let Some(run) = &self.task_run_id {
            validate::line("taskRunId", run, 512)?;
        }
        if let Some(task) = &self.task_id {
            validate::id("taskId", task)?;
        }
        serde_json::to_string(self).map_err(|_| Error::invalid("sourceRef", "is not valid"))
    }

    pub(crate) fn decode(value: Option<String>) -> Result<Option<Self>> {
        value
            .map(|value| serde_json::from_str(&value).map_err(|_| Error::Corrupt("suggestion source".into())))
            .transpose()
    }
}
