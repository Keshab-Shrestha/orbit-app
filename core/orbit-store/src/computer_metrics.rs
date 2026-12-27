use crate::{
    Result, Store,
    time::{iso, now_ms, parse_iso},
};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    time::Duration,
};

fn read(path: &Path) -> Option<Connection> {
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    c.busy_timeout(Duration::from_millis(100)).ok()?;
    Some(c)
}

impl Store {
    // Optional counters are isolated from the audit and the app's rollback schema.
    fn metric_write(&self, work: impl FnOnce(&Connection) -> rusqlite::Result<usize>) {
        let run = || -> Result<()> {
            let path = self.path().with_file_name("computer-performance.sqlite");
            crate::private_fs::file()
                .create(true)
                .append(true)
                .open(&path)?;
            let db = Connection::open(path)?;
            db.busy_timeout(Duration::from_millis(50))?;
            db.execute_batch("CREATE TABLE IF NOT EXISTS sessions(
                id TEXT PRIMARY KEY, thread TEXT, started INTEGER NOT NULL, repeats INTEGER DEFAULT 0,
                instant INTEGER DEFAULT 0, confirmed INTEGER DEFAULT 0, recipes INTEGER DEFAULT 0, reused INTEGER DEFAULT 0)")?;
            work(&db)?;
            Ok(())
        };
        if run().is_err() {
            tracing::warn!("Computer metrics unavailable");
        }
    }

    pub fn monitor_start(&self, id: &str, thread: Option<&str>, at: i64) {
        self.metric_write(|db| {
            db.execute(
                "DELETE FROM sessions WHERE started < ?1",
                [now_ms() - crate::computer::COMPUTER_AUDIT_RETENTION_DAYS * 86400000i64],
            )?;
            db.execute(
                "INSERT OR IGNORE INTO sessions(id,thread,started) VALUES(?,?,?)",
                params![id, thread, at],
            )
        });
    }
    pub fn monitor_repeats(&self, id: &str, count: u32) {
        self.metric_write(|db| {
            db.execute(
                "UPDATE sessions SET repeats=max(repeats,?) WHERE id=?",
                params![count, id],
            )
        });
    }
    pub fn monitor_shortcut(&self, id: &str, recipe: bool, success: bool) {
        self.metric_write(|db|db.execute("UPDATE sessions SET instant=instant+?,confirmed=confirmed+?,recipes=recipes+?,reused=reused+? WHERE id=?",
            params![!recipe,!recipe&&success,recipe,recipe&&success,id]));
    }

    pub fn computer_performance(&self) -> Result<Vec<Value>> {
        let db = Connection::open_with_flags(self.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let mut stmt=db.prepare("WITH recent AS (SELECT session_id,max(id) last FROM computer_audit GROUP BY session_id ORDER BY last DESC LIMIT 20)
            SELECT a.session_id,min(at),max(at),max(CASE WHEN action_kind!='halt' THEN at END),
            sum(driver_ms),sum(step_ms),sum(action_kind NOT IN ('start','halt')),
            sum(verdict NOT IN ('allowed','owner_allowed') OR coalesce(effect IN ('refused','partial'),0)),
            sum(coalesce(effect='suspected_noop',0)),sum(coalesce(effect='unverifiable',0)),
            max(action_kind='halt'),sum(code IN ('CYCLE_STOP','REPEAT_STOP')),max(CASE WHEN action_kind='halt' THEN code END),sum(code='DUPLICATE_WRITE')
            FROM computer_audit a JOIN recent r ON a.session_id=r.session_id GROUP BY a.session_id ORDER BY max(a.id) DESC")?;
        let mut rows:Vec<Value>=stmt.query_map([],|r|{
            let n=|i:usize| r.get::<_,i64>(i);
            Ok(json!({"sessionId":r.get::<_,String>(0)?,"start":n(1)?,"last":n(2)?,"activeEnd":r.get::<_,Option<i64>>(3)?,
                "driverMs":r.get::<_,Option<i64>>(4)?,"stepMs":r.get::<_,Option<i64>>(5)?,"actions":n(6)?,
                "failed":n(7)?,"noop":n(8)?,"unverified":n(9)?,"ended":n(10)?!=0,"cycles":n(11)?,"stopCode":r.get::<_,Option<String>>(12)?,"prevented":n(13)?}))
        })?.collect::<rusqlite::Result<_>>()?;
        if rows.is_empty() {
            return Ok(rows);
        }
        let metrics = read(&self.path().with_file_name("computer-performance.sqlite"));
        let mut owners = HashMap::new();
        for row in &mut rows {
            let id = row["sessionId"].as_str().unwrap().to_owned();
            if let Some((thread,started,counts))=metrics.as_ref().and_then(|m|m.query_row(
                "SELECT thread,started,repeats,instant,confirmed,recipes,reused FROM sessions WHERE id=?",[&id],|r|
                  Ok((r.get::<_,Option<String>>(0)?,r.get::<_,i64>(1)?,[r.get::<_,i64>(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?]))).ok()){
                if let Some(t)=thread {owners.insert(id,t);}
                row["start"]=json!(started.min(row["start"].as_i64().unwrap()));
                for (key,n) in ["repeated","instant","confirmed","recipes","reused"].into_iter().zip(counts){row[key]=n.into();}
            }
            let start = row["start"].as_i64().unwrap();
            row["elapsedMs"] = json!(row["last"].as_i64().unwrap() - start);
            row["workMs"] = json!(row["activeEnd"].as_i64().map(|t| (t - start).max(0)));
            row["startedAt"] = json!(iso(start));
        }
        let dir = self.path().with_file_name("userdata");
        if let Some(projection) = read(&dir.join("statev2.sqlite"))
            && attach_usage(&db, &projection, &dir, &owners, &mut rows).is_err()
        {
            tracing::debug!("Computer usage links unavailable");
        }
        Ok(rows)
    }
}

#[derive(Default)]
struct Usage {
    turns: HashSet<(String, String)>,
    incomplete: bool,
    planner: Option<Option<f64>>,
    gaps: Vec<i64>,
    last: Option<(String, String, i64)>,
}

fn load_json(path: &Path) -> Value {
    std::fs::read(path)
        .ok()
        .and_then(|v| serde_json::from_slice(&v).ok())
        .unwrap_or(Value::Null)
}

fn price(model: &str, tokens: [i64; 4], settings: &Value, rates: &Value) -> Option<f64> {
    let [input, output, read, write] = tokens;
    let alias = settings["usageModelAliases"][model]
        .as_str()
        .unwrap_or(model);
    let custom = &settings["usagePriceOverrides"][model];
    let cached = &rates["document"][alias];
    let (i, o, r, w) = if custom.is_object() {
        let i = custom["inputCostPerMillionTokens"].as_f64()?;
        (
            i,
            custom["outputCostPerMillionTokens"].as_f64()?,
            custom["cacheReadCostPerMillionTokens"]
                .as_f64()
                .unwrap_or(i),
            custom["cacheWriteCostPerMillionTokens"]
                .as_f64()
                .unwrap_or(i),
        )
    } else {
        let rate = |k: &str| cached[k].as_f64().map(|n| n * 1e6);
        let i = rate("input_cost_per_token")?;
        (
            i,
            rate("output_cost_per_token")?,
            rate("cache_read_input_token_cost").unwrap_or(i),
            rate("cache_creation_input_token_cost").unwrap_or(i),
        )
    };
    let usd = ((input - read - write).max(0) as f64 * i
        + output as f64 * o
        + read as f64 * r
        + write as f64 * w)
        / 1e6;
    (usd.is_finite() && usd >= 0.).then_some(usd)
}

fn attach_usage(
    db: &Connection,
    projection: &Connection,
    dir: &Path,
    owners: &HashMap<String, String>,
    rows: &mut [Value],
) -> rusqlite::Result<()> {
    let mut links: HashMap<String, Usage> = HashMap::new();
    let mut sessions: HashMap<(String, String), HashSet<String>> = HashMap::new();
    let since = iso(rows
        .iter()
        .filter_map(|r| r["start"].as_i64())
        .min()
        .unwrap_or(0)
        - 86400000);
    let mut q=projection.prepare("SELECT thread_id,provider_turn_id,json_extract(payload_json,'$.toolName'),
        json_extract(payload_json,'$.startedAt'),json_extract(payload_json,'$.completedAt'),
        CASE WHEN json_valid(json_extract(payload_json,'$.input')) THEN
          coalesce(json_extract(json_extract(payload_json,'$.input'),'$.session_id'),
                   json_extract(json_extract(payload_json,'$.input'),'$.arguments.session_id')) END,
        CASE WHEN json_extract(payload_json,'$.toolName') LIKE '%computer_start' OR json_extract(payload_json,'$.toolName') LIKE '%computer_task' THEN substr(json_extract(payload_json,'$.output'),1,512) END
        FROM orchestration_v2_projection_turn_items WHERE type='dynamic_tool' AND updated_at>=?1
        AND instr(payload_json,'computer_')>0 AND json_valid(payload_json) AND json_extract(payload_json,'$.toolName') LIKE '%computer_%' ORDER BY 4")?;
    let mut items = q.query([since])?;
    while let Some(r) = items.next()? {
        let text = |i: usize| r.get::<_, String>(i).ok();
        let Some(name) = text(2) else { continue };
        let tool = name
            .rsplit("__")
            .next()
            .unwrap_or("")
            .rsplit(['.', ':', '/'])
            .next()
            .unwrap_or("");
        if tool == "computer_task" && !matches!(name.as_str(), "computer_task" | "mcp__orbit__computer_task" | "orbit.computer_task") {
            continue;
        }
        let id = match tool {
            "computer_start" | "computer_task" => text(6).and_then(|v| {
                v.split_once(if tool == "computer_task" { "Computer task session_id: " } else { "Session started. session_id: " })?
                    .1
                    .split_once('.')
                    .map(|s| s.0.to_owned())
            }),
            "computer_do" | "computer_halt" => text(5),
            _ => None,
        };
        let (Some(id), Some(thread)) = (id, text(0)) else {
            continue;
        };
        if owners.get(&id).is_some_and(|t| *t != thread) {
            continue;
        }
        let usage = links.entry(id.clone()).or_default();
        if tool == "computer_task" {
            usage.planner = Some(text(6).and_then(|v| {
                v.split_once(". Planner USD ")?.1.split_once(',')?.0.parse::<f64>().ok()
                    .filter(|cost| cost.is_finite() && *cost >= 0.)
            }));
        }
        let Some(turn) = text(1).filter(|v| !v.is_empty()) else {
            usage.incomplete = true;
            continue;
        };
        sessions
            .entry((thread.clone(), turn.clone()))
            .or_default()
            .insert(id);
        usage.turns.insert((thread.clone(), turn.clone()));
        if let (Some((t, k, end)), Some(start)) = (&usage.last, text(3).and_then(|s| parse_iso(&s)))
            && t == &thread
            && k == &turn
            && start >= *end
        {
            usage.gaps.push(start - end);
        }
        usage.last = text(4)
            .and_then(|s| parse_iso(&s))
            .map(|end| (thread, turn, end));
    }
    let mut details = HashMap::new();
    if let Ok(mut summary) = projection.prepare(
        "SELECT e.session,e.thread,e.actual,e.planner_usd,e.planner_turns,e.planner_input,
         e.planner_output,e.planner_read,e.planner_write,e.reason,t.provider_turn_id
         FROM mac_execution_routes e
         LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=e.run AND a.thread_id=e.thread
         LEFT JOIN orchestration_v2_projection_provider_turns t ON t.run_attempt_id=a.attempt_id AND t.thread_id=e.thread
         WHERE e.session IS NOT NULL AND e.finished IS NOT NULL"
    ) {
        let mut recorded = summary.query([])?;
        while let Some(entry) = recorded.next()? {
            let id: String = entry.get(0)?;
            let thread: String = entry.get(1)?;
            if owners.get(&id) != Some(&thread) {
                continue;
            }
            let usage = links.entry(id.clone()).or_default();
            let cost = entry.get::<_, Option<f64>>(3)?.filter(|n| n.is_finite() && *n >= 0.);
            usage.planner = Some(cost);
            let count = |index: usize| entry.get::<_, i64>(index).ok().filter(|n| *n >= 0);
            details.insert(id.clone(),json!({
                "route":entry.get::<_,String>(2)?, "result":entry.get::<_,String>(9)?,
                "turns":count(4), "input":count(5), "output":count(6), "read":count(7), "write":count(8)
            }));
            if let Some(turn) = entry.get::<_, Option<String>>(10)? {
                let key = (thread,turn);
                sessions.entry(key.clone()).or_default().insert(id);
                usage.turns.insert(key);
            } else {
                usage.incomplete = true;
            }
        }
    }
    let settings = load_json(&dir.join("settings.json"));
    let rates = load_json(&dir.join("usage-model-rates.json"));
    let mut query=db.prepare("SELECT model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens FROM usage_events WHERE thread_id=? AND turn_id=?")?;
    for row in rows {
        let Some(u) = links.get(row["sessionId"].as_str().unwrap()) else {
            continue;
        };
        if let Some(info) = details.get(row["sessionId"].as_str().unwrap()) {
            row["execution"] = info.clone();
        }
        if let Some(planner) = u.planner {
            row["plannerUsd"] = json!(planner);
        }
        if !u.gaps.is_empty() {
            row["waitMs"] = json!(u.gaps.iter().sum::<i64>());
        }
        let mut totals = [0i64; 4];
        let mut cost = Some(0.);
        let mut reported = Some(0.);
        let mut missing = u.incomplete || u.turns.is_empty();
        for key in &u.turns {
            if sessions[key].len() != 1 {
                missing = true;
                break;
            }
            let Some((model, tokens)) = query
                .query_row(params![key.0, key.1], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        [r.get::<_, i64>(1)?, r.get(2)?, r.get(3)?, r.get(4)?],
                    ))
                })
                .optional()?
            else {
                missing = true;
                break;
            };
            reported = reported.and_then(|sum| {
                let amount: f64 = projection.query_row(
                    "SELECT json_extract(payload_json,'$.reportedCostUsd')
                     FROM orchestration_v2_projection_provider_turns WHERE thread_id=? AND provider_turn_id=?",
                    params![key.0, key.1], |r| r.get(0)
                ).ok()?;
                (amount >= 0. && (sum + amount).is_finite()).then_some(sum + amount)
            });
            for (a, b) in totals.iter_mut().zip(tokens) {
                *a += b;
            }
            cost = cost
                .zip(price(&model, tokens, &settings, &rates))
                .map(|(a, b)| a + b);
        }
        if !missing {
            row["usage"] = json!({"turns":u.turns.len(),"input":totals[0],"output":totals[1],"read":totals[2],"write":totals[3],"usd":cost,"reportedUsd":reported});
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    #[test]
    fn sessions_deduplicate_usage_and_exclude_shared_turns() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::open(tmp.path(), Arc::new(|_| {})).unwrap();
        let at = now_ms() - 5000;
        store.monitor_start("a", Some("thread"), at);
        store.monitor_shortcut("a", false, true);
        store.monitor_shortcut("a", true, false);
        store.monitor_repeats("a", 2);
        store.monitor_repeats("a", 1);
        let db = Connection::open(store.path()).unwrap();
        for (offset, kind, verdict, effect) in [
            (100, "start", "allowed", None),
            (250, "click", "allowed", Some("suspected_noop")),
            (800, "click", "denied", None),
            (900, "halt", "allowed", None),
        ] {
            db.execute("INSERT INTO computer_audit(at,session_id,step,action_kind,verdict,code,effect,driver_ms,step_ms) VALUES(?,'a',?,?,?,'TEST',?,10,15)",params![at+offset,offset,kind,verdict,effect]).unwrap();
        }
        let old = store.computer_performance().unwrap();
        let first = &old[0];
        assert_eq!(first["elapsedMs"], 900);
        assert_eq!(first["workMs"], 800);
        assert_eq!(first["driverMs"], 40);
        assert_eq!(first["confirmed"], 1);
        assert_eq!(first["recipes"], 1);
        assert_eq!(first["reused"], 0);
        assert_eq!(first["repeated"], 2);
        assert_eq!(first["failed"], 1);
        assert_eq!(first["noop"], 1);
        assert!(first["usage"].is_null());
        let dir = tmp.path().join("userdata");
        std::fs::create_dir_all(&dir).unwrap();
        let p = Connection::open(dir.join("statev2.sqlite")).unwrap();
        p.execute_batch("CREATE TABLE orchestration_v2_projection_turn_items(thread_id,provider_turn_id,type,updated_at,payload_json)").unwrap();
        let item = |offset: i64, data: Value| {
            let mut v = data;
            v["startedAt"] = json!(iso(at + offset));
            v["completedAt"] = json!(iso(at + offset + 100));
            p.execute("INSERT INTO orchestration_v2_projection_turn_items VALUES('thread','turn','dynamic_tool',?,?)",params![iso(at+offset),v.to_string()]).unwrap();
        };
        item(
            0,
            json!({"toolName":"computer_start","output":{"text":"Session started. session_id: a. test"}}),
        );
        item(
            500,
            json!({"toolName":"mcp__orbit__computer_do","input":{"session_id":"a","text":"secret"}}),
        );
        db.execute("INSERT INTO usage_events(at,provider,model,thread_id,turn_id,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,ok) VALUES(?,'p','m','thread','turn',100,20,30,10,1)",[at]).unwrap();
        let summary = store.computer_performance().unwrap();
        assert_eq!(summary[0]["waitMs"], 400);
        assert_eq!(summary[0]["usage"]["input"], 100);
        assert!(summary[0]["usage"]["usd"].is_null());
        assert!(summary[0]["usage"]["reportedUsd"].is_null());
        p.execute_batch(r#"CREATE TABLE orchestration_v2_projection_provider_turns(thread_id,provider_turn_id,payload_json);
            INSERT INTO orchestration_v2_projection_provider_turns VALUES('thread','turn','{"reportedCostUsd":0.002}')"#).unwrap();
        assert_eq!(store.computer_performance().unwrap()[0]["usage"]["reportedUsd"],0.002);
        assert!(!summary[0].to_string().contains("secret"));
        std::fs::write(dir.join("settings.json"),r#"{"usagePriceOverrides":{"m":{"inputCostPerMillionTokens":2,"outputCostPerMillionTokens":10,"cacheReadCostPerMillionTokens":1,"cacheWriteCostPerMillionTokens":5}}}"#).unwrap();
        assert_eq!(
            store.computer_performance().unwrap()[0]["usage"]["usd"],
            0.0004
        );
        item(850, json!({"toolName":"mcp__orbit__computer_task","output":{"text":"Computer task session_id: a. Planner USD 0.03, done"}}));
        item(900, json!({"toolName":"mcp__other__computer_task","output":{"text":"Computer task session_id: a. Planner USD 99, done"}}));
        let summary = store.computer_performance().unwrap();
        assert_eq!(summary[0]["plannerUsd"], 0.03);
        assert_eq!(summary[0]["usage"]["reportedUsd"],0.002);
        item(
            1200,
            json!({"toolName":"computer_do","input":{"session_id":"b"}}),
        );
        assert!(store.computer_performance().unwrap()[0]["usage"].is_null());
    }
}
