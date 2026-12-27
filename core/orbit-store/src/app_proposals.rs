//! What an agent proposes for apps (ADR-076). A proposal is a request, kept apart from the apps. Nothing changes until the owner
//! approves it on the Apps page, so the store still takes no model input into an app. A new proposal for the same app replaces the old one.
//! At most 10 proposals wait. The page is checked when the proposal is made, so the agent learns of a bad page at once.
use crate::{
    Change, ChangeKind, Collection, Error, Result, Store, new_id,
    agents::string_enum,
    apps::{APP_DESCRIPTION_MAX, APP_NAME_MAX, App, AppKind, AppSource, check_page, insert_app, known_id, load_app, remove_app, replace_app},
    time::now_ms,
    validate,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

pub const MAX_PROPOSALS: usize = 10;

string_enum!(ProposalAction { Create => "create", Update => "update", Remove => "remove" });

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppProposal {
    pub id: String,
    pub action: ProposalAction,
    /// The app that an update or a remove names. Absent for a create.
    pub app_id: Option<String>,
    /// The name of that app now, so the card can say what it changes.
    pub app_name: Option<String>,
    pub name: Option<String>,
    pub description: Option<String>,
    pub can_ask: Option<bool>,
    pub created_at: i64,
}

/// A proposal and its page, for the card.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppProposalPage {
    #[serde(flatten)]
    pub proposal: AppProposal,
    pub html: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewAppProposal {
    pub action: ProposalAction,
    pub app_id: Option<String>,
    pub name: Option<String>,
    pub description: Option<String>,
    pub html: Option<String>,
    #[serde(default)]
    pub can_ask: bool,
}

const COLUMNS: &str = "p.id, p.action, p.app_id, a.name, p.name, p.description, p.can_ask, p.created_at";
const FROM: &str = "FROM app_proposals p LEFT JOIN apps a ON a.id = p.app_id";

type Row = (String, String, Option<String>, Option<String>, Option<String>, Option<String>, Option<i64>, i64);

fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Row> {
    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?))
}

fn build(row: Row) -> Result<AppProposal> {
    let (id, action, app_id, app_name, name, description, can_ask, created_at) = row;
    Ok(AppProposal { id, action: ProposalAction::parse(&action)?, app_id, app_name, name, description, can_ask: can_ask.map(|v| v == 1), created_at })
}

fn load(conn: &Connection, id: &str) -> Result<AppProposal> {
    let row = conn.query_row(&format!("SELECT {COLUMNS} {FROM} WHERE p.id = ?1"), [id], from_row).optional()?.ok_or(Error::NotFound { what: "proposal" })?;
    build(row)
}

fn load_html(conn: &Connection, id: &str) -> Result<Option<String>> {
    Ok(conn.query_row("SELECT html FROM app_proposals WHERE id = ?1", [id], |r| r.get(0))?)
}

impl Store {
    /// Every waiting proposal, oldest first. No page text.
    pub fn list_app_proposals(&self) -> Result<Vec<AppProposal>> {
        let conn = self.lock();
        let mut stmt = conn.prepare(&format!("SELECT {COLUMNS} {FROM} ORDER BY p.created_at, p.id"))?;
        let rows = stmt.query_map([], from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        rows.into_iter().map(build).collect()
    }

    pub fn get_app_proposal(&self, id: &str) -> Result<AppProposalPage> {
        validate::id("id", id)?;
        let conn = self.lock();
        let proposal = load(&conn, id)?;
        let html = load_html(&conn, id)?;
        Ok(AppProposalPage { proposal, html })
    }

    /// Record a proposal. Nothing about the apps changes. A waiting proposal for the same app is replaced.
    pub fn propose_app(&self, new: NewAppProposal) -> Result<AppProposal> {
        let (name, description, html) = match new.action {
            ProposalAction::Remove => (None, None, None),
            _ => {
                let name = validate::line("name", new.name.as_deref().unwrap_or(""), APP_NAME_MAX)?;
                let description = validate::line("description", new.description.as_deref().unwrap_or(""), APP_DESCRIPTION_MAX)?;
                let html = new.html.clone().unwrap_or_default();
                check_page(&html)?;
                (Some(name), Some(description), Some(html))
            }
        };
        let app_id = match (new.action, new.app_id.as_deref()) {
            (ProposalAction::Create, None) => None,
            (ProposalAction::Create, Some(_)) => return Err(Error::invalid("appId", "a new app has no id yet")),
            (_, None) => return Err(Error::invalid("appId", "must name an app")),
            (_, Some(id)) => {
                known_id(id)?;
                Some(id.to_owned())
            }
        };
        let id = new_id();
        let proposal = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            if let Some(app_id) = &app_id {
                load_app(&tx, app_id)?; // an unknown app is a 404 now, not at approval
                tx.execute("DELETE FROM app_proposals WHERE app_id = ?1", [app_id])?;
            }
            let waiting: i64 = tx.query_row("SELECT COUNT(*) FROM app_proposals", [], |r| r.get(0))?;
            if usize::try_from(waiting).unwrap_or(usize::MAX) >= MAX_PROPOSALS {
                return Err(Error::conflict("too_many_proposals", format!("{MAX_PROPOSALS} proposals already wait for the owner")));
            }
            tx.execute(
                "INSERT INTO app_proposals (id, action, app_id, name, description, html, can_ask, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![id, new.action.as_str(), app_id, name, description, html, name.as_ref().map(|_| i64::from(new.can_ask)), now_ms()],
            )?;
            tx.commit()?;
            load(&conn, &id)?
        };
        self.emit(vec![Change::new(Collection::Apps, &id, ChangeKind::Created)]);
        Ok(proposal)
    }

    /// The owner approves: the change is made now, and the proposal is gone. Returns the app that was made or changed, or `None` for a remove.
    /// A proposal that no longer fits (the app is gone, or 30 apps exist) is refused and stays, so the owner can reject it.
    pub fn approve_app_proposal(&self, id: &str) -> Result<Option<App>> {
        validate::id("id", id)?;
        let (app, kind, app_id) = {
            let mut conn = self.lock();
            let tx = conn.transaction()?;
            let proposal = load(&tx, id)?;
            let html = load_html(&tx, id)?.unwrap_or_default();
            let name = proposal.name.clone().unwrap_or_default();
            let description = proposal.description.clone().unwrap_or_default();
            let can_ask = proposal.can_ask.unwrap_or(false);
            let (app_id, kind) = match proposal.action {
                // A proposal of this kind is a page: only `remove` is proposed now, and an older create proposal holds HTML.
                ProposalAction::Create => (insert_app(&tx, &name, &description, &html, AppKind::Html, can_ask, AppSource::Agent)?, ChangeKind::Created),
                ProposalAction::Update => {
                    let app_id = proposal.app_id.clone().unwrap_or_default();
                    replace_app(&tx, &app_id, &name, &description, &html, can_ask, AppSource::Agent)?;
                    (app_id, ChangeKind::Updated)
                }
                ProposalAction::Remove => {
                    let app_id = proposal.app_id.clone().unwrap_or_default();
                    remove_app(&tx, &app_id)?;
                    (app_id, ChangeKind::Deleted)
                }
            };
            tx.execute("DELETE FROM app_proposals WHERE id = ?1", [id])?;
            tx.commit()?;
            let app = if kind == ChangeKind::Deleted { None } else { Some(load_app(&conn, &app_id)?) };
            (app, kind, app_id)
        };
        self.emit(vec![Change::new(Collection::Apps, &app_id, kind), Change::new(Collection::Apps, id, ChangeKind::Deleted)]);
        Ok(app)
    }

    /// The owner says no. The proposal is deleted and no app changes.
    pub fn reject_app_proposal(&self, id: &str) -> Result<()> {
        validate::id("id", id)?;
        if self.lock().execute("DELETE FROM app_proposals WHERE id = ?1", [id])? == 0 {
            return Err(Error::NotFound { what: "proposal" });
        }
        self.emit(vec![Change::new(Collection::Apps, id, ChangeKind::Deleted)]);
        Ok(())
    }
}
