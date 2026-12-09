//! Enrolls the bootstrap admin's second factor once, for the harness's `up` on a stack with a two-factor key (#708),
//! and prints the TOTP secret for its .env (`HARNESS_ADMIN_TOTP_SECRET`). Reads the harness's settings
//! (`HARNESS_BASE_URL`, `HARNESS_ADMIN_USERNAME`, `HARNESS_ADMIN_PASSWORD`). Fails when the admin has a second factor
//! already: the server never shows a secret again, so a stack enrolled without keeping it needs `down` and `up`.

use std::process::ExitCode;

use contract::{Client, SETTINGS, two_factor};

fn main() -> ExitCode {
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("a Tokio runtime");
    runtime.block_on(async {
        let admin = Client::sign_in(&SETTINGS.admin_username, &SETTINGS.admin_password).await;
        if let Some(secret) = two_factor::enroll(&admin, &SETTINGS.admin_password).await {
            println!("{secret}");
            ExitCode::SUCCESS
        } else {
            eprintln!("The admin has a second factor already, and its secret can't be read back: down, then up.");
            ExitCode::FAILURE
        }
    })
}
