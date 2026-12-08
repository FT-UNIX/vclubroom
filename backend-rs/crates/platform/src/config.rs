//! Settings come from the environment, read through a function (normally `std::env::var`) so tests never touch the
//! process environment. The names are the Java backend's wherever both read the same thing.

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("{0} is not set")]
    Missing(&'static str),
    #[error("{name} is not a valid number: {value:?}")]
    NotANumber { name: &'static str, value: String },
    #[error("{name} is true or false, not {value:?}")]
    NotAFlag { name: &'static str, value: String },
}

/// `true`/`false` (or `1`/`0`).
pub(crate) fn flag(
    var: impl Fn(&str) -> Option<String>,
    name: &'static str,
    default: bool,
) -> Result<bool, ConfigError> {
    match var(name).as_deref() {
        None => Ok(default),
        Some("true" | "1") => Ok(true),
        Some("false" | "0") => Ok(false),
        Some(value) => Err(ConfigError::NotAFlag { name, value: value.to_owned() }),
    }
}

pub(crate) fn text(var: impl Fn(&str) -> Option<String>, name: &str, default: &str) -> String {
    var(name).unwrap_or_else(|| default.to_owned())
}

pub(crate) fn number<T: std::str::FromStr>(
    var: impl Fn(&str) -> Option<String>,
    name: &'static str,
    default: T,
) -> Result<T, ConfigError> {
    match var(name) {
        None => Ok(default),
        Some(value) => value.parse().map_err(|_| ConfigError::NotANumber { name, value }),
    }
}

#[cfg(test)]
pub(crate) fn vars(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> + use<> {
    let map: std::collections::HashMap<String, String> =
        pairs.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
    move |k| map.get(k).cloned()
}
