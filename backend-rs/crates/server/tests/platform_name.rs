//! The platform is Clubroom (E63-S02, owner decision U-45): no code in the workspace says the old name. Comments may,
//! as history; the scan skips them.

use std::path::{Path, PathBuf};

fn says_the_old_name(code: &str) -> bool {
    let lower = code.to_ascii_lowercase().replace("%20", " ");
    lower.contains("virtualclubroom")
        || lower.split("virtual").skip(1).any(|rest| rest.trim_start_matches([' ', '_', '-']).starts_with("clubroom"))
}

/// The line without a comment: `//`, `///` and `//!` lines, and `//` after code.
fn without_comment(line: &str) -> &str {
    if line.trim_start().starts_with("//") {
        return "";
    }
    line.find(" //").map_or(line, |cut| &line[..cut])
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).expect("a readable directory").flatten() {
        let path = entry.path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

#[test]
fn no_code_says_the_old_name() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).parent().expect("crates/");
    let mut files = Vec::new();
    rust_files(crates, &mut files);
    assert!(files.len() > 50, "the scan sees the workspace: {}", files.len());
    let found: Vec<String> = files
        .iter()
        .filter(|f| !f.ends_with("platform_name.rs"))
        .flat_map(|file| {
            let text = std::fs::read_to_string(file).unwrap_or_default();
            text.lines()
                .enumerate()
                .filter(|(_, line)| says_the_old_name(without_comment(line)))
                .map(|(i, line)| format!("{}:{}: {}", file.display(), i + 1, line.trim()))
                .collect::<Vec<_>>()
        })
        .collect();
    assert!(found.is_empty(), "the old name in code:\n{}", found.join("\n"));
}

#[test]
fn comments_are_skipped_but_code_is_not() {
    assert!(!says_the_old_name(without_comment("//! Virtual Clubroom's domain")));
    assert!(!says_the_old_name(without_comment("let a = 1; // Virtual Clubroom")));
    assert!(says_the_old_name(without_comment(r#"ics.text("PRODID", "-//Virtual Clubroom//vclubroom//EN");"#)));
    assert!(says_the_old_name(without_comment(r#"const UA: &str = "VirtualClubroom-LinkIcons/1.0";"#)));
    assert!(says_the_old_name("issuer=Virtual%20Clubroom"));
}
