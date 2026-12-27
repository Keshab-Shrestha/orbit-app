//! `orbit-computer-sim scenario.json [...]` prints one plain table for each scenario. It reads files and posts nothing.
use orbit_computer::sim;

fn main() {
    let paths: Vec<String> = std::env::args().skip(1).collect();
    if paths.is_empty() {
        eprintln!("usage: orbit-computer-sim scenario.json [scenario.json ...]");
        std::process::exit(2);
    }
    let mut failed = false;
    for path in paths {
        let result = std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}")).and_then(|text| sim::run(&text));
        match result {
            Ok(report) => println!("{}", sim::table(&report)),
            Err(e) => {
                eprintln!("error: {e}");
                failed = true;
            }
        }
    }
    if failed {
        std::process::exit(1);
    }
}
