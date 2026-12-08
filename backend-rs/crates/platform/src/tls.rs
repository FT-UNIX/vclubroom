//! The TLS settings every reqwest client in the process is built with.
//!
//! reqwest is built with rustls and no provider of its own ([`crate::egress`] needs TLS; aws-lc would bring a C
//! toolchain into the build). Left to itself, its rustls backend also looks for the system's certificates, and the
//! image is `scratch`, with none: building a client, even one for plain HTTP to `SeaweedFS`, fails. So every client
//! gets this configuration instead: ring, and Mozilla's roots built in.

use std::sync::Arc;

/// Ring with Mozilla's roots, safe default protocol versions, no client certificate.
///
/// # Errors
/// rustls refuses the protocol versions (it doesn't, for ring's defaults).
pub fn config() -> Result<rustls::ClientConfig, String> {
    let roots = rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
    // Deprecated for lacking post-quantum key exchange: the clients here talk plain HTTP on the compose network or
    // fetch public favicons, neither of which needs it.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    Ok(rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth())
}

#[cfg(test)]
mod tests {
    /// A client builds from it without the system's certificates or a process-wide provider (the image has neither).
    #[test]
    fn a_client_builds_with_only_this() {
        let tls = super::config().unwrap();
        assert!(reqwest::Client::builder().use_preconfigured_tls(tls).build().is_ok());
    }
}
