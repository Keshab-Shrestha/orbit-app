use orbit_computer::{
    action::Action,
    driver::{Effect, FakeDriver, FakeText},
    session::{Answer, Config, Session, SystemClock},
};
use serde_json::json;
use std::time::Instant;

fn main() {
    for (name, app, tasks) in [
        ("select month", "Calendar", "May"),
        ("inspect entry", "Bookshelf", "Details"),
        ("change view", "Gallery", "Grid"),
        ("focus search", "Catalog", "Search"),
        ("pick date", "Calendar", "June|Tuesday|Morning"),
        ("sort shelf", "Bookshelf", "Shelf|Sort|Author|Ascending"),
        (
            "filter photos",
            "Gallery",
            "Albums|Travel|Filter|Landscape|Preview",
        ),
        (
            "select size",
            "Catalog",
            "Categories|Books|Hardcover|Format|Large|Preview",
        ),
        (
            "review chapters",
            "Bookshelf",
            "Contents|One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten|Index",
        ),
        (
            "inspect folders",
            "Gallery",
            "Albums|Paris|Rome|Tokyo|Kyoto|Seoul|Berlin|Oslo|Prague|Milan|Madrid|Lisbon|Riga|Bern|Vienna|Athens|London|Overview",
        ),
    ] {
        let labels: Vec<_> = tasks.split('|').collect();
        for run in 1..=3 {
            let bundle = format!("org.orbit.fixture.{}", app.to_lowercase());
            let elements = (1..=62)
                .map(|i| {
                    let label = labels
                        .get(i - 1)
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| format!("Collection item {i}"));
                    json!({"id":i,"role":"AXButton","label":label})
                })
                .collect::<Vec<_>>();
            let mut driver = FakeDriver::new(serde_json::from_value(json!({
                "apps":[{"bundle_id":bundle,"name":app,"pid":1}],
                "windows":[{"app":bundle,"window_id":1,"focused":1,"title":app,"elements":elements}]
            })).unwrap()).unwrap();
            let mut session = Session::new(Config::default(), Box::new(SystemClock::new()));
            let start = Instant::now();
            session.request_start("benchmark", name, &[bundle]).unwrap();
            session.answer_start(Answer::Allow);
            session.approve_chat();
            let mut cards = 1;
            let mut replies = vec![];
            let mut ok = true;
            for i in 0..=labels.len() {
                let raw = if i == 0 {
                    json!({"kind":"look","app":app})
                } else {
                    let label = labels[i - 1].to_string();
                    driver.push_effect(Effect::Confirmed);
                    driver.push_change(move |spec| {
                        spec.windows[0].elements[i - 1].label = format!("Selected {label}");
                        spec.windows[0].texts = vec![FakeText {
                            label: "Selection".into(),
                            value: label,
                        }];
                    });
                    json!({"kind":"click","element":i})
                };
                let r = session.step(&Action::parse(&raw).unwrap(), &mut driver, &mut |_| {
                    cards += 1;
                    Answer::Allow
                });
                ok &= matches!(
                    r.verdict,
                    orbit_computer::session::Verdict::Allowed
                        | orbit_computer::session::Verdict::OwnerAllowed
                ) && (i == 0 || r.texts.first().is_some_and(|t| t.value == labels[i - 1]));
                replies.push(json!({"cmd":if i==0 {"start"} else {"do"},"started":true,"ok":true,
                    "decision":if i==0 {"owner_allowed"} else {r.verdict.as_str()},"code":r.code,
                    "effect":r.effect.map(|e|e.as_str()),"app":app,"refreshed":true,"window_key":session.window_key(),
                    "elements":r.elements.iter().map(|e|json!({"id":e.id,"role":e.role,"label":e.label})).collect::<Vec<_>>(),
                    "texts":r.texts.iter().map(|t|json!({"label":t.label,"value":t.value})).collect::<Vec<_>>()}));
                if !ok {
                    break;
                }
            }
            println!(
                "{}",
                json!({"task":name,"run":run,"ok":ok && driver.input_calls()==labels.len() as u32,
                "wall_us":start.elapsed().as_micros(),"driver_ms":session.audit().rows().iter().filter_map(|a|a.driver_ms).sum::<u64>(),
                "cards":cards,"replies":replies})
            );
        }
    }
}
