//! Makes a login for #1732's carried-login check (scripts/contract-harness.sh carried) and prints its `Cookie`
//! header: a new harness person, signed in now, before the harness sets the stack's cut-over. Reads the harness's
//! settings (`HARNESS_BASE_URL`, the admin's).

use std::process::ExitCode;

use contract::person;

fn main() -> ExitCode {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("a Tokio runtime");
    runtime.block_on(async {
        let carried = person("carried").await;
        if let Some(cookies) = carried.browser.cookie_header() {
            println!("{cookies}");
            ExitCode::SUCCESS
        } else {
            eprintln!("The sign-in left no cookies.");
            ExitCode::FAILURE
        }
    })
}
