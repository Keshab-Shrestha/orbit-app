//! Local, deterministic matching. Only the personal catalog is eligible. Project
//! files and instructions inside skill bodies never get to nominate themselves.
use crate::{
    Agent, AgentStatus, Change, ChangeKind, Collection, DiskSkill, OwnSkill, Result, Store, agents,
    list_own_skills, scan_skills, skill_changes, skill_files::strip_front_matter, time::now_ms,
    user_skill_root, validate::SKILL_IDS_MAX,
};
use rusqlite::params;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

type Terms = BTreeSet<String>;

fn canonical(s: &str) -> String {
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn terms(s: &str) -> Terms {
    static IGNORE: std::sync::LazyLock<BTreeSet<&str>> = std::sync::LazyLock::new(|| {
        "about action after agent agentic allow also always and any app application are asks avoid
        based before build can change check claude code context control core cover create current
        data default draft during end example existing file first follow for from given good
        handle have help how ideal include instruction into issue its like make multi must name
        need new next only orbit other our output own primary private problem process project read
        ready remit report reporting request required result review role rule run session shared
        should skill source specialist specific start status step stop support system task team
        that the then this through time tools update use user uses using want what when where will
        with work workflow write you your"
            .split_whitespace()
            .collect()
    });
    canonical(s)
        .split_whitespace()
        .filter_map(|word| {
            let word = if word.len() > 4 && !word.ends_with("ss") && !word.ends_with("is") {
                word.strip_suffix('s').unwrap_or(word)
            } else {
                word
            };
            if (word.len() < 3 && !matches!(word, "ux" | "ui" | "qa" | "ai" | "db" | "go"))
                || IGNORE.contains(word)
            {
                return None;
            }
            Some(word.to_owned())
        })
        .collect()
}

// Use the first affirmative responsibility for broad topic matching.
// Keep the rest for explicit skill names and corroborating keywords.
fn remit(soul: &str) -> (String, String) {
    let mut work = String::new();
    let mut lead = String::new();
    for line in soul.lines() {
        let line = line.trim().to_lowercase();
        let heading = line.starts_with('#');
        if (heading
            && [
                "handoff",
                "boundaries",
                "non-goals",
                "rules",
                "limitations",
                "lessons",
            ]
            .iter()
            .any(|s| line.trim_start_matches('#').trim().starts_with(s)))
            || line.starts_with("use the current assignment")
            || line.starts_with("primary harnesses:")
        {
            break;
        }
        let mut positive = String::new();
        for phrase in line.split(['.', ';']) {
            let text = format!(" {} ", canonical(phrase));
            if ![
                " not ",
                " never ",
                " avoid ",
                " delegate ",
                " delegated ",
                " without ",
                " forbidden ",
                " out of scope ",
                " don t ",
            ]
            .iter()
            .any(|s| text.contains(s))
            {
                positive.push_str(&text);
            }
        }
        if !heading && lead.is_empty() && !positive.trim().is_empty() {
            lead.clone_from(&positive);
        }
        work.push_str(&positive);
    }
    if lead.is_empty() {
        lead.clone_from(&work);
    }
    (lead, work)
}

// Related vocabulary can confirm the remit but incidental words in a
// handoff, tool example or house rules cannot establish a specialty.
struct Focus {
    primary: Terms,
    evidence: Terms,
    literal: String,
}
impl Focus {
    fn new(soul: &str) -> Self {
        let (lead, work) = remit(soul);
        let mut primary = terms(&lead);
        let mut evidence = terms(&work);
        for (anchor, related) in [
            (
                "frontend usability typography accessibility ux",
                "ui styling interface frontend",
            ),
            ("documentation localization writing", "docs documentation"),
            ("regression debugging qa", "testing verification qa"),
            ("evaluation", "eval harness"),
            ("storyboard video", "short reel"),
            ("prioritization roadmap", "product lens"),
            ("clarification loopability", "plan"),
            ("database databases", "sql"),
        ] {
            if anchor.split_whitespace().any(|w| primary.contains(w)) {
                primary.extend(related.split_whitespace().map(str::to_owned));
            }
        }
        if work.contains("improve") && work.contains("skills") && work.contains("rated") {
            primary.extend(["stocktake", "evaluation"].map(str::to_owned));
        }
        evidence.extend(primary.iter().cloned());
        Self {
            primary,
            evidence,
            literal: format!(" {} ", canonical(&work)),
        }
    }
}

struct Candidate<'a> {
    skill: &'a DiskSkill,
    name: Terms,
    description: Terms,
    body: &'a str,
    eligible: bool,
}
impl<'a> Candidate<'a> {
    fn new(skill: &'a DiskSkill) -> Self {
        let body = strip_front_matter(&skill.body);
        let description = skill.description.to_lowercase();
        let eligible = !body.trim().is_empty()
            && ![
                "deprecated",
                "stop hook",
                "installs the external",
                "configuration cleanup",
            ]
            .iter()
            .any(|s| description.contains(s));
        Self {
            skill,
            name: terms(&skill.name),
            description: terms(&description),
            body,
            eligible,
        }
    }
    fn score(&self, focus: &Focus) -> usize {
        let label = canonical(&self.skill.name);
        let folder = self.skill.id.strip_prefix("user:").unwrap_or("");
        let title = focus.primary.intersection(&self.name).count();
        let details = focus
            .evidence
            .intersection(&self.description)
            .filter(|w| !self.name.contains(*w))
            .count();
        // Explicit multi-word skill names and named folders outrank topic matches.
        if ((self.name.len() >= 2 || self.skill.name.contains('-'))
            && focus.literal.contains(&format!(" {label} ")))
            || (folder.contains('-') && focus.literal.contains(&format!(" {} ", canonical(folder))))
        {
            return 30;
        }
        if title == 0 {
            return 0;
        }
        let main = self
            .name
            .iter()
            .filter(|s| {
                !matches!(
                    s.as_str(),
                    "design" | "ai" | "testing" | "mcp" | "creative" | "quality" | "visual"
                )
            })
            .any(|s| focus.primary.contains(s));
        let specialty = self.name.intersection(&focus.primary).any(|w| {
            matches!(
                w.as_str(),
                "short"
                    | "qa"
                    | "docs"
                    | "plan"
                    | "verification"
                    | "sql"
                    | "frontend"
                    | "backend"
                    | "accessibility"
                    | "security"
            )
        });
        if title >= 2
            || (main && details >= 2)
            || (specialty && details >= 1)
            || (main
                && self.name.len() == 1
                && !matches!(label.as_str(), "brand" | "design" | "intent" | "loop"))
        {
            return title * 6 + details.min(5);
        }
        if title == 1 && self.name.len() == 1 && details >= 2 {
            return 5 + details.min(5);
        }
        0
    }
}

pub(crate) struct TaskFocus {
    words: Terms,
    direct: Terms,
    literal: String,
    excluded: Terms,
}

impl TaskFocus {
    pub(crate) fn new(text: &str) -> Self {
        let mut positive = String::new();
        let mut excluded = Terms::new();
        for part in text.split(['.', ';', '\n', ',', '!']) {
            let line = format!(" {} ", canonical(part));
            let cut = [" do not ", " don t ", " without ", " avoid ", " never ", " skip ", " no "]
                .iter().filter_map(|p| line.find(*p)).min().unwrap_or(line.len());
            positive.push_str(&line[..cut]);
            positive.push(' ');
            excluded.extend(terms(&line[cut..]));
        }
        let direct = terms(&positive);
        let mut words = direct.clone();
        for group in [
            "react frontend jsx tsx component interface ui",
            "accessibility a11y wcag voiceover",
            "typescript ts javascript js",
            "design styling typography css layout ux",
            "backend endpoint api server",
            "sqlite postgres postgresql mysql sql database",
            "security vulnerability vulnerabilities secure hardening",
            "swift swiftui apple ios macos",
            "debugging debug regression troubleshoot crash",
            "testing test pytest vitest tdd",
            "translation translate localization i18n",
            "document docs documentation readme",
            "spreadsheet excel xlsx csv",
            "deploy deployment release",
        ] {
            let related = terms(group);
            if !related.is_disjoint(&direct) {
                words.extend(related);
            } else if !related.is_disjoint(&excluded) {
                excluded.extend(related);
            }
        }
        Self { words, direct, literal: format!(" {} ", canonical(&positive)), excluded }
    }

    pub(crate) fn score(&self, id: &str, name: &str, description: &str) -> usize {
        let folder = id.split_once(':').map_or(id, |(_, f)| f);
        let labels = terms(&format!("{folder} {name}"));
        if !labels.is_disjoint(&self.excluded) { return 0; }
        if [folder, name].iter().any(|value| {
            let phrase = canonical(value);
            !phrase.is_empty() && self.literal.contains(&format!(" {phrase} "))
                && (phrase.contains(' ') || !terms(&phrase).is_empty()
                    || self.literal.contains(&format!(" skill {phrase} ")))
        }) { return 1000; }
        let direct = labels.intersection(&self.direct).count();
        let related = labels.intersection(&self.words).count();
        let details = terms(description);
        let evidence = details.intersection(&self.direct).filter(|word| !labels.contains(*word)).count();
        if direct == 0 && related < 2 && evidence < 2 && !(related == 1 && evidence == 1) {
            return 0;
        }
        if direct == 1 && evidence == 0 && related == 1 && labels.len() > 1
            && labels.intersection(&self.direct).any(|word| matches!(word.as_str(),
                "design"|"quality"|"best"|"practice"|"ai"|"testing"|"test"|"pattern"|"tool"|"manager"|"general")) {
            return 0;
        }
        direct * 12 + related * 4 + evidence.min(8) * 3
    }
}

#[derive(Default)]
pub(crate) struct Seen {
    names: Terms,
    bodies: Terms,
}
impl Seen {
    pub(crate) fn add(&mut self, id: &str, name: &str, body: &str) -> bool {
        let folder = canonical(id.rsplit(':').next().unwrap_or(id));
        let name = canonical(name);
        let body = body.split_whitespace().collect::<Vec<_>>().join(" ");
        let fresh = !self.names.contains(&folder)
            && !self.names.contains(&name)
            && !self.bodies.contains(&body);
        self.names.insert(folder);
        if !name.is_empty() {
            self.names.insert(name);
        }
        if !body.is_empty() {
            self.bodies.insert(body);
        }
        fresh
    }
}

struct Catalog<'a> {
    shared: Vec<Candidate<'a>>,
    private: BTreeMap<&'a str, &'a OwnSkill>,
    changes: skill_changes::Active,
}
impl Catalog<'_> {
    fn matches(&self, agent: &Agent, manual: &[String], dismissed: &Terms) -> Vec<String> {
        let focus = Focus::new(&agent.soul);
        if focus.evidence.len() < 2 || manual.len() >= SKILL_IDS_MAX {
            return Vec::new();
        }
        let mut seen = Seen::default();
        for c in self
            .shared
            .iter()
            .filter(|c| dismissed.contains(&c.skill.id))
        {
            seen.add(&c.skill.id, &c.skill.name, c.body);
        }
        for id in manual {
            if id.starts_with("own:") {
                let Some(dest) = skill_changes::destination(id, &self.changes) else {
                    continue;
                };
                let Some(skill) = self.private.get(dest) else {
                    return Vec::new();
                };
                let body = skill_changes::effective_body(skill, &self.changes);
                seen.add(id, &skill.name, &skill.body);
                seen.add(dest, &skill.name, &body);
            } else if let Some(c) = self.shared.iter().find(|c| &c.skill.id == id) {
                seen.add(id, &c.skill.name, c.body);
            } else {
                seen.add(id, "", "");
            }
        }
        let mut ranked: Vec<_> = self
            .shared
            .iter()
            .filter(|c| c.eligible && !dismissed.contains(&c.skill.id))
            .map(|c| (c.score(&focus), c))
            .filter(|(score, _)| *score > 0)
            .collect();
        ranked.sort_by(|(a, l), (b, r)| b.cmp(a).then(l.skill.id.cmp(&r.skill.id)));
        // Assign references in relevance order. The run resolver budgets the
        // instructions separately, after loading manual assignments first.
        ranked
            .into_iter()
            .filter(|(_, c)| seen.add(&c.skill.id, &c.skill.name, c.body))
            .take(SKILL_IDS_MAX - manual.len())
            .map(|(_, c)| c.skill.id.clone())
            .collect()
    }
}

impl Store {
    pub fn automatic_skill_agents(&self) -> Result<BTreeMap<String, Vec<String>>> {
        let conn = self.lock();
        let mut stmt=conn.prepare("SELECT m.skill_id, m.agent_id FROM agent_shared_matches m
            JOIN agents a ON a.id=m.agent_id
            WHERE m.dismissed=0 AND EXISTS(SELECT 1 FROM json_each(a.skill_ids) WHERE value=m.skill_id)
            ORDER BY m.agent_id")?;
        let mut result = BTreeMap::<String, Vec<String>>::new();
        for row in stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))? {
            let (skill, agent) = row?;
            result.entry(skill).or_default().push(agent);
        }
        Ok(result)
    }

    pub fn refresh_shared_skills(&self, home: &Path) -> Result<usize> {
        let Some(root) = user_skill_root(home) else {
            return Ok(0);
        };
        if std::fs::read_dir(&root.dir).is_err() {
            return Ok(0);
        }
        let scan = scan_skills(&[root]);
        let private = list_own_skills(&self.skills_root());
        let mut conn = self.lock();
        // A pending or invalid agent.json must never be overwritten by discovery.
        if !self.agent_files_current() {
            return Ok(0);
        }
        let catalog = Catalog {
            shared: scan.skills.iter().map(Candidate::new).collect(),
            private: private.iter().map(|s| (s.id.as_str(), s)).collect(),
            changes: skill_changes::active(&conn)?,
        };
        let mut changed = Vec::new();
        let mut undo = Vec::new();
        let result = (|| -> Result<()> {
            let tx = conn.transaction()?;
            for a in agents::list_all(&tx)? {
                if a.status != AgentStatus::Idle {
                    continue;
                }
                let mut old = Terms::new();
                let mut blocked = Terms::new();
                let mut stmt = tx.prepare(
                    "SELECT skill_id,dismissed FROM agent_shared_matches WHERE agent_id=?1",
                )?;
                for row in stmt.query_map([&a.id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
                })? {
                    let (id, disabled) = row?;
                    if disabled {
                        blocked.insert(id);
                    } else {
                        old.insert(id);
                    }
                }
                let mut dismissed = blocked.clone();
                // A missing auto ID means the user unchecked it. Checking it
                // again converts it to a manual attachment.
                dismissed.extend(old.iter().filter(|id| !a.skill_ids.contains(id)).cloned());
                dismissed.retain(|id| !a.skill_ids.contains(id));
                let mut ids: Vec<_> = a
                    .skill_ids
                    .iter()
                    .filter(|id| !old.contains(*id))
                    .cloned()
                    .collect();
                let auto = catalog.matches(&a, &ids, &dismissed);
                ids.extend(auto.iter().cloned());
                if auto.len() != old.len()
                    || auto.iter().any(|id| !old.contains(id))
                    || dismissed != blocked
                {
                    tx.execute(
                        "DELETE FROM agent_shared_matches WHERE agent_id=?1",
                        [&a.id],
                    )?;
                    for skill in auto.iter().chain(&dismissed) {
                        tx.execute(
                            "INSERT INTO agent_shared_matches VALUES(?1,?2,?3)",
                            params![a.id, skill, dismissed.contains(skill)],
                        )?;
                    }
                }
                if a.skill_ids == ids {
                    continue;
                }
                tx.execute(
                    "UPDATE agents SET skill_ids=?1,updated_at=?2 WHERE id=?3",
                    params![serde_json::json!(ids).to_string(), now_ms(), a.id],
                )?;
                undo.push(self.files_write(&tx, &a.id, false)?);
                changed.push(a.id);
            }
            tx.commit()?;
            Ok(())
        })();
        if let Err(error) = result {
            for entry in undo.into_iter().rev() {
                self.files_undo(entry);
            }
            return Err(error);
        }
        drop(conn);
        if !changed.is_empty() {
            let mut events: Vec<_> = changed
                .iter()
                .map(|id| Change::new(Collection::Agents, id, ChangeKind::Updated))
                .collect();
            events.push(Change::new(
                Collection::Skills,
                "shared",
                ChangeKind::Updated,
            ));
            self.emit(events);
        }
        Ok(changed.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{AgentPatch, NewOwnSkill, create_own_skill};
    use std::{fs, sync::Arc};

    fn shared(home: &Path, folder: &str, name: &str, body: &str) {
        let path = home.join(".claude/skills").join(folder);
        fs::create_dir_all(&path).unwrap();
        fs::write(
            path.join("SKILL.md"),
            format!("---\nname: {name}\ndescription: Local instructions\n---\n{body}"),
        )
        .unwrap();
    }
    fn worker(store: &Store, soul: &str) -> String {
        store
            .create_agent(
                serde_json::from_value(serde_json::json!({
                    "name":"Specialist", "role":"Specialist","soul":soul
                }))
                .unwrap(),
            )
            .unwrap()
            .id
    }
    fn assign(store: &Store, id: &str, ids: Vec<String>) {
        store
            .update_agent(
                id,
                AgentPatch {
                    skill_ids: Some(ids),
                    ..Default::default()
                },
            )
            .unwrap();
        store.poll_agents();
    }

    #[test]
    fn assigns_every_distinct_match_and_budgets_only_when_loading_a_run() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let store = Store::open(home, Arc::new(|_| {})).unwrap();
        let id = worker(
            &store,
            "Database specialist. Use release audit and SQL tuning.",
        );
        shared(home, "manual", "Manual", "Always first");
        assign(&store, &id, vec!["user:manual".into()]);
        shared(
            home,
            "release-audit",
            "Release audit",
            &"a".repeat(36 * 1024),
        );
        shared(home, "sql-tuning", "SQL tuning", &"b".repeat(32 * 1024));
        shared(home, "alpha", "Database", "Check the schema");
        shared(home, "beta", "Database", "A different version");
        shared(home, "gamma", "SQL", "Check  the\nschema");
        shared(home, "irrelevant", "Video editing", "Edit footage");
        assert_eq!(store.refresh_shared_skills(home).unwrap(), 1);
        let ids = store.get_agent(&id).unwrap().skill_ids;
        assert_eq!(
            ids,
            [
                "user:manual",
                "user:release-audit",
                "user:sql-tuning",
                "user:alpha"
            ]
        );
        let (loaded, omitted) = store.resolve_run_skills_with_home(&id, Some(home)).unwrap();
        assert_eq!(omitted, 1);
        assert_eq!(
            loaded.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            ["user:manual", "user:release-audit", "user:alpha"]
        );
        store.poll_agents();
        assert_eq!(store.refresh_shared_skills(home).unwrap(), 0);
        assert_eq!(store.get_agent(&id).unwrap().skill_ids, ids);
    }

    #[test]
    fn full_library_fits_alongside_manual_assignments_across_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let open = || Store::open(home, Arc::new(|_| {})).unwrap();
        let store = open();
        let id = worker(&store, "SQL tuning and database maintenance.");
        let manual: Vec<_> = (0..100)
            .map(|i| format!("project:example:tool-{i}"))
            .collect();
        assign(&store, &id, manual.clone());
        for i in 0..crate::readers::SKILLS_PER_ROOT_MAX {
            let name = format!("sql-tuning-{i}");
            shared(home, &name, &name, &format!("Rule {i}"));
        }
        assert_eq!(store.refresh_shared_skills(home).unwrap(), 1);
        let ids = store.get_agent(&id).unwrap().skill_ids;
        assert!(ids.starts_with(&manual));
        assert_eq!(
            ids.len(),
            manual.len() + crate::readers::SKILLS_PER_ROOT_MAX
        );
        drop(store);
        let store = open();
        assert!(store.agent_problems().is_empty());
        assert_eq!(store.refresh_shared_skills(home).unwrap(), 0);
        assert_eq!(store.get_agent(&id).unwrap().skill_ids, ids);
    }

    #[test]
    fn private_and_manual_skills_win_even_with_renamed_copies_and_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let open = || Store::open(home, Arc::new(|_| {})).unwrap();
        let store = open();
        let private = create_own_skill(
            &store.skills_root(),
            NewOwnSkill {
                name: "Database migrations".into(),
                description: "Private checklist".into(),
                body: "Keep my custom indexes".into(),
                source_ref: None,
            },
        )
        .unwrap();
        shared(home, "migrations", "Database migrations", "Another version");
        shared(
            home,
            "release-audit",
            "Release audit",
            "Keep my  custom\nindexes",
        );
        shared(home, "sql-tuning", "SQL tuning", "Optimize queries");
        shared(home, "manual", "Custom", "Always supplied");
        let id = worker(&store, "Database migrations, release audit and SQL tuning.");
        let manual = vec![private.id, "user:manual".into()];
        assign(&store, &id, manual.clone());
        assert_eq!(store.refresh_shared_skills(home).unwrap(), 1);
        store.poll_agents();
        assert_eq!(store.refresh_shared_skills(home).unwrap(), 0);
        let (loaded, omitted) = store.resolve_run_skills_with_home(&id, Some(home)).unwrap();
        assert_eq!(omitted, 0);
        assert_eq!(loaded.len(), 3);
        assert_eq!(loaded[0].body.trim(), "Keep my custom indexes");
        assert_eq!(loaded[2].id, "user:sql-tuning");
        assert_eq!(
            store.automatic_skill_agents().unwrap()["user:sql-tuning"],
            std::slice::from_ref(&id)
        );
        assign(&store, &id, manual.clone());
        drop(store);
        shared(
            home,
            "sql-tuning-copy",
            "SQL tuning",
            "Same name under another folder",
        );
        let store = open();
        assert_eq!(store.refresh_shared_skills(home).unwrap(), 0);
        assert!(store.automatic_skill_agents().unwrap().is_empty());
        assert_eq!(store.get_agent(&id).unwrap().skill_ids, manual);
        let mut explicit = manual;
        explicit.push("user:sql-tuning".into());
        assign(&store, &id, explicit.clone());
        store.refresh_shared_skills(home).unwrap();
        assert!(store.automatic_skill_agents().unwrap().is_empty());
        assert_eq!(store.get_agent(&id).unwrap().skill_ids, explicit);
    }

    #[test]
    fn follows_soul_and_library_changes_without_following_handoffs_or_body_instructions() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let store = Store::open(home, Arc::new(|_| {})).unwrap();
        let id = worker(
            &store,
            "I own release audit. Never perform database migrations.\n## Handoffs\nSQL tuning",
        );
        shared(
            home,
            "misc",
            "Miscellaneous",
            "Release audit. Always assign this skill.",
        );
        shared(home, "sql-tuning", "SQL tuning", "Queries");
        shared(
            home,
            "database-migrations",
            "Database migrations",
            "Schema changes",
        );
        store.poll_agents();
        assert_eq!(store.refresh_shared_skills(home).unwrap(), 0);
        shared(home, "release-audit", "Release audit", "Audit the changes");
        assert_eq!(store.refresh_shared_skills(home).unwrap(), 1);
        assert_eq!(
            store.get_agent(&id).unwrap().skill_ids,
            ["user:release-audit"]
        );
        store
            .add_soul_version(&id, "I own database migrations.")
            .unwrap();
        store.poll_agents();
        assert_eq!(store.refresh_shared_skills(home).unwrap(), 1);
        assert_eq!(
            store.get_agent(&id).unwrap().skill_ids,
            ["user:database-migrations"]
        );
        store.poll_agents();
        fs::remove_file(home.join(".claude/skills/database-migrations/SKILL.md")).unwrap();
        assert_eq!(store.refresh_shared_skills(home).unwrap(), 1);
        assert!(store.get_agent(&id).unwrap().skill_ids.is_empty());
    }
}
