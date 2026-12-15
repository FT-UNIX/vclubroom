//! Object storage (`SeaweedFS` over the S3 API, ARCHITECTURE.md §1 media), as Java's `S3ObjectStorage`: rusty-s3 signs
//! each request, reqwest sends it. Two addresses, as Java's: `S3_ENDPOINT` is how this service reaches storage (on
//! the compose network), `S3_PUBLIC_ENDPOINT` (else `APP_PUBLIC_URL`) is what browsers reach, which upload URLs are
//! signed for. Path-style URLs, as Java's `forcePathStyle`.

use std::collections::BTreeMap;
use std::ops::Range;
use std::time::Duration;

use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};
use time::OffsetDateTime;
use url::Url;

use crate::config::ConfigError;

/// How long a request to storage may take: it's on the same network.
const TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone)]
pub struct ObjectStore {
    internal: Url,
    public: Url,
    region: String,
    credentials: Credentials,
    http: reqwest::Client,
}

/// A presigned upload (Java's `PresignedUpload`): the PUT must send `headers` exactly (they're signed); browsers set
/// `host` themselves.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PresignedUpload {
    pub url: String,
    pub headers: BTreeMap<String, Vec<String>>,
    pub expires_at: OffsetDateTime,
}

/// What storage holds under a key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stored {
    pub size_bytes: i64,
    pub content_type: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum StorageError {
    #[error("storage: {0}")]
    Http(#[from] reqwest::Error),
    #[error("storage answered {0}")]
    Status(u16),
    #[error("storage address: {0}")]
    Address(String),
    #[error("storage: the file ended before the part asked for")]
    Short,
}

impl ObjectStore {
    /// Java's names (`app.storage` in application.yml). The keys have no default: a role that uses storage refuses to
    /// start without them, rather than sign with a development key (#633). The dev setup and the harness set them.
    ///
    /// # Errors
    /// `S3_ACCESS_KEY` or `S3_SECRET_KEY` unset or empty; an address that isn't an http(s) URL.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let get = |name: &str, default: &str| var(name).filter(|v| !v.is_empty()).unwrap_or_else(|| default.to_owned());
        let required = |name: &'static str| var(name).filter(|v| !v.is_empty()).ok_or(ConfigError::Missing(name));
        let public = var("S3_PUBLIC_ENDPOINT")
            .filter(|e| !e.is_empty())
            .or_else(|| var("APP_PUBLIC_URL").filter(|e| !e.is_empty()))
            .unwrap_or_else(|| "http://localhost:5173".to_owned());
        Self::new(
            &get("S3_ENDPOINT", "http://localhost:8333"),
            &public,
            "us-east-1",
            &required("S3_ACCESS_KEY")?,
            &required("S3_SECRET_KEY")?,
        )
        .map_err(|e| ConfigError::Invalid("S3_ENDPOINT or S3_PUBLIC_ENDPOINT", e))
    }

    /// # Errors
    /// An address that isn't an http(s) URL.
    pub fn new(internal: &str, public: &str, region: &str, key: &str, secret: &str) -> Result<Self, String> {
        let parse = |u: &str| Url::parse(u.trim_end_matches('/')).map_err(|e| format!("{u}: {e}"));
        let http = reqwest::Client::builder()
            .use_preconfigured_tls(crate::tls::config()?)
            .timeout(TIMEOUT)
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            internal: parse(internal)?,
            public: parse(public)?,
            region: region.to_owned(),
            credentials: Credentials::new(key, secret),
            http,
        })
    }

    fn bucket(&self, base: &Url, name: &str) -> Result<Bucket, StorageError> {
        Bucket::new(base.clone(), UrlStyle::Path, name.to_owned(), self.region.clone())
            .map_err(|e| StorageError::Address(e.to_string()))
    }

    /// A PUT URL browsers can upload to for `ttl`, with the content type signed in (Java's presigner signs it and
    /// `host`), and the length too (#1512): the link writes exactly the declared size, never more. `now` is when it's
    /// signed.
    ///
    /// # Errors
    /// A bucket name that can't be in a URL.
    pub fn presign_upload(
        &self,
        bucket: &str,
        key: &str,
        content_type: &str,
        size_bytes: i64,
        ttl: Duration,
        now: OffsetDateTime,
    ) -> Result<PresignedUpload, StorageError> {
        let bucket = self.bucket(&self.public, bucket)?;
        let mut put = bucket.put_object(Some(&self.credentials), key);
        put.headers_mut().insert("content-type", content_type.to_owned());
        put.headers_mut().insert("content-length", size_bytes.to_string());
        let at =
            jiff::Timestamp::from_second(now.unix_timestamp()).map_err(|e| StorageError::Address(e.to_string()))?;
        let url = put.sign_with_time(ttl, &at);
        let host = match self.public.port() {
            Some(port) => format!("{}:{port}", self.public.host_str().unwrap_or_default()),
            None => self.public.host_str().unwrap_or_default().to_owned(),
        };
        let headers = BTreeMap::from([
            ("content-length".to_owned(), vec![size_bytes.to_string()]),
            ("content-type".to_owned(), vec![content_type.to_owned()]),
            ("host".to_owned(), vec![host]),
        ]);
        let ttl = time::Duration::try_from(ttl).unwrap_or(time::Duration::ZERO);
        Ok(PresignedUpload {
            url: url.to_string(),
            headers,
            expires_at: now.replace_millisecond(0).unwrap_or(now) + ttl,
        })
    }

    /// A GET URL for a private file, good for `ttl` from `now` (Java's `presignDownload`): what private attachments
    /// are shown with, to people already allowed to see them.
    ///
    /// # Errors
    /// A bucket name that can't be in a URL.
    pub fn presign_download(
        &self,
        bucket: &str,
        key: &str,
        ttl: Duration,
        now: OffsetDateTime,
    ) -> Result<String, StorageError> {
        let bucket = self.bucket(&self.public, bucket)?;
        let get = bucket.get_object(Some(&self.credentials), key);
        let at =
            jiff::Timestamp::from_second(now.unix_timestamp()).map_err(|e| StorageError::Address(e.to_string()))?;
        Ok(get.sign_with_time(ttl, &at).to_string())
    }

    /// What's under `key`, or None.
    ///
    /// # Errors
    /// Storage can't be reached, or answers anything but found or not found.
    pub async fn head(&self, bucket: &str, key: &str) -> Result<Option<Stored>, StorageError> {
        let bucket = self.bucket(&self.internal, bucket)?;
        let url = bucket.head_object(Some(&self.credentials), key).sign(Duration::from_secs(60));
        let answer = self.http.head(url).send().await?;
        match answer.status().as_u16() {
            404 => Ok(None),
            s if (200..300).contains(&s) => {
                let header = |name| answer.headers().get(name).and_then(|v| v.to_str().ok());
                Ok(Some(Stored {
                    size_bytes: header("content-length").and_then(|l| l.parse().ok()).unwrap_or(0),
                    content_type: header("content-type").map(str::to_owned),
                }))
            }
            s => Err(StorageError::Status(s)),
        }
    }

    /// The bytes of `range` under `key` (E62-S03: an upload's header). Never more than the range, even from a store
    /// that ignores it.
    ///
    /// # Errors
    /// Storage can't be reached, or answers anything but the part asked for: 404 when the file is gone,
    /// [`StorageError::Short`] when it ends before the range does.
    pub async fn read_range(&self, bucket: &str, key: &str, range: Range<u64>) -> Result<Vec<u8>, StorageError> {
        let want = usize::try_from(range.end.saturating_sub(range.start)).map_err(|_| StorageError::Short)?;
        if want == 0 {
            return Ok(Vec::new());
        }
        let bucket = self.bucket(&self.internal, bucket)?;
        let url = bucket.get_object(Some(&self.credentials), key).sign(Duration::from_secs(60));
        let mut answer =
            self.http.get(url).header("range", format!("bytes={}-{}", range.start, range.end - 1)).send().await?;
        match answer.status().as_u16() {
            206 => {}
            200 if range.start == 0 => {} // the whole file: its first bytes are the range's
            s => return Err(StorageError::Status(s)),
        }
        let mut bytes = Vec::with_capacity(want);
        while bytes.len() < want {
            let Some(chunk) = answer.chunk().await? else { break };
            bytes.extend_from_slice(&chunk[..chunk.len().min(want - bytes.len())]);
        }
        if bytes.len() < want {
            return Err(StorageError::Short);
        }
        Ok(bytes)
    }

    /// Writes `body` under `key`, replacing what's there (#1468: an upload without its metadata).
    ///
    /// # Errors
    /// Storage can't be reached or refuses.
    pub async fn put(&self, bucket: &str, key: &str, content_type: &str, body: Vec<u8>) -> Result<(), StorageError> {
        let bucket = self.bucket(&self.internal, bucket)?;
        let mut put = bucket.put_object(Some(&self.credentials), key);
        put.headers_mut().insert("content-type", content_type.to_owned());
        let url = put.sign(Duration::from_secs(60));
        let answer = self.http.put(url).header("content-type", content_type).body(body).send().await?;
        match answer.status().as_u16() {
            s if (200..300).contains(&s) => Ok(()),
            s => Err(StorageError::Status(s)),
        }
    }

    /// Copies `from` to `to` inside the bucket, in storage (#1512: a completed upload's final key, which its upload
    /// link can't write to). Type and contents as they are.
    ///
    /// # Errors
    /// Storage can't be reached or refuses (404 when `from` is gone).
    pub async fn copy(&self, bucket: &str, from: &str, to: &str) -> Result<(), StorageError> {
        let source = format!("/{bucket}/{from}");
        let bucket = self.bucket(&self.internal, bucket)?;
        let mut put = bucket.put_object(Some(&self.credentials), to);
        put.headers_mut().insert("x-amz-copy-source", source.clone());
        let url = put.sign(Duration::from_secs(60));
        let answer = self.http.put(url).header("x-amz-copy-source", source).send().await?;
        let status = answer.status().as_u16();
        // S3 can answer 200 and still say it failed, in the body
        let body = answer.text().await?;
        match status {
            s if (200..300).contains(&s) && !body.contains("<Error>") => Ok(()),
            s if (200..300).contains(&s) => Err(StorageError::Status(500)),
            s => Err(StorageError::Status(s)),
        }
    }

    /// Removes `key` (gone already is fine).
    ///
    /// # Errors
    /// Storage can't be reached or refuses.
    pub async fn delete(&self, bucket: &str, key: &str) -> Result<(), StorageError> {
        let bucket = self.bucket(&self.internal, bucket)?;
        let url = bucket.delete_object(Some(&self.credentials), key).sign(Duration::from_secs(60));
        let answer = self.http.delete(url).send().await?;
        match answer.status().as_u16() {
            404 => Ok(()),
            s if (200..300).contains(&s) => Ok(()),
            s => Err(StorageError::Status(s)),
        }
    }

    /// Makes the bucket if it isn't there (Java's `BucketInitializer`; safe on several instances).
    ///
    /// # Errors
    /// Storage can't be reached or refuses.
    pub async fn ensure_bucket(&self, name: &str) -> Result<(), StorageError> {
        if self.bucket_exists(name).await? {
            return Ok(());
        }
        let bucket = self.bucket(&self.internal, name)?;
        let url = bucket.create_bucket(&self.credentials).sign(Duration::from_secs(60));
        let answer = self.http.put(url).header("content-length", "0").send().await?;
        match answer.status().as_u16() {
            // Another instance made it meanwhile.
            409 => Ok(()),
            s if (200..300).contains(&s) => Ok(()),
            s => Err(StorageError::Status(s)),
        }
    }

    /// Whether the bucket is there: also the status page's "storage answers".
    ///
    /// # Errors
    /// Storage can't be reached, or answers anything but found or not found.
    pub async fn bucket_exists(&self, name: &str) -> Result<bool, StorageError> {
        let bucket = self.bucket(&self.internal, name)?;
        let url = bucket.head_bucket(Some(&self.credentials)).sign(Duration::from_secs(60));
        let answer = self.http.head(url).send().await?;
        match answer.status().as_u16() {
            404 => Ok(false),
            s if (200..300).contains(&s) => Ok(true),
            s => Err(StorageError::Status(s)),
        }
    }
}

#[cfg(test)]
mod tests {
    use time::macros::datetime;

    use super::*;

    fn store() -> ObjectStore {
        ObjectStore::new("http://seaweedfs:8333", "https://club.example/", "us-east-1", "AKID", "secret").unwrap()
    }

    #[test]
    fn an_upload_is_signed_for_the_public_address_with_its_type() {
        let at = datetime!(2026-12-08 10:00:00.5 UTC);
        let up = store()
            .presign_upload("media-public", "emoji/2026/12/x", "image/png", 2048, Duration::from_secs(600), at)
            .unwrap();
        let url = Url::parse(&up.url).unwrap();
        assert_eq!((url.host_str(), url.path()), (Some("club.example"), "/media-public/emoji/2026/12/x"));
        let query: BTreeMap<_, _> = url.query_pairs().collect();
        assert_eq!(query["X-Amz-SignedHeaders"], "content-length;content-type;host"); // #1512: the size too
        assert_eq!(query["X-Amz-Expires"], "600");
        assert_eq!(query["X-Amz-Date"], "20261208T100000Z");
        assert_eq!(up.headers["content-type"], ["image/png"]);
        assert_eq!(up.headers["content-length"], ["2048"]);
        assert_eq!(up.headers["host"], ["club.example"]);
        assert_eq!(up.expires_at, datetime!(2026-12-08 10:10:00 UTC));
    }

    #[test]
    fn the_keys_are_required() {
        let all = [("S3_ACCESS_KEY", "AKID"), ("S3_SECRET_KEY", "secret")];
        assert!(ObjectStore::from_vars(crate::config::vars(&all)).is_ok());
        for (missing, empty) in [(0, false), (1, false), (1, true)] {
            let mut vars = all.to_vec();
            if empty {
                vars[missing].1 = "";
            } else {
                vars.remove(missing);
            }
            let name = all[missing].0;
            assert!(
                matches!(ObjectStore::from_vars(crate::config::vars(&vars)), Err(ConfigError::Missing(n)) if n == name),
                "{name} missing or empty"
            );
        }
    }

    #[test]
    fn a_port_is_part_of_the_signed_host() {
        let store = ObjectStore::new("http://s:8333", "http://127.0.0.1:18080", "us-east-1", "k", "s").unwrap();
        let up = store.presign_upload("b", "k", "video/mp4", 1, Duration::from_secs(60), OffsetDateTime::UNIX_EPOCH);
        assert_eq!(up.unwrap().headers["host"], ["127.0.0.1:18080"]);
    }
}
