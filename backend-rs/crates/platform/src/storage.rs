//! Where browsers fetch public files (ARCHITECTURE.md §1, media): `S3_PUBLIC_ENDPOINT`, else `APP_PUBLIC_URL`, as
//! Java's `app.media.public-endpoint` reads them. A public file is at `<endpoint>/<bucket>/<key>`; nothing is signed.

use crate::config::ConfigError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublicFiles {
    endpoint: String,
}

impl PublicFiles {
    /// # Errors
    /// Neither variable is set.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let endpoint = var("S3_PUBLIC_ENDPOINT")
            .filter(|e| !e.is_empty())
            .or_else(|| var("APP_PUBLIC_URL").filter(|e| !e.is_empty()))
            .ok_or(ConfigError::Missing("S3_PUBLIC_ENDPOINT (or APP_PUBLIC_URL)"))?;
        Ok(Self::new(&endpoint))
    }

    #[must_use]
    pub fn new(endpoint: &str) -> Self {
        Self { endpoint: endpoint.trim_end_matches('/').to_owned() }
    }

    #[must_use]
    pub fn url(&self, bucket: &str, key: &str) -> String {
        format!("{}/{bucket}/{key}", self.endpoint)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::vars;

    #[test]
    fn the_public_endpoint_falls_back_to_the_site() {
        let files = PublicFiles::from_vars(vars(&[("APP_PUBLIC_URL", "https://club.example/")])).unwrap();
        assert_eq!(files.url("media-public", "emoji/a.png"), "https://club.example/media-public/emoji/a.png");
        let own = vars(&[("S3_PUBLIC_ENDPOINT", "https://files.example"), ("APP_PUBLIC_URL", "https://club.example")]);
        assert_eq!(PublicFiles::from_vars(own).unwrap().url("b", "k"), "https://files.example/b/k");
        assert!(PublicFiles::from_vars(vars(&[])).is_err());
    }
}
