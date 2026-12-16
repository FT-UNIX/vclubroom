//! The gateway's view of sessions (#598 F5): whoami's handle (`X-Vc-Session-Id`), asked through identity.

use std::future::Future;
use std::pin::Pin;

use identity::sessions::{self, Handle};
use platform::kv::ConnectionManager;

/// Whether the sessions behind open sockets still hold: identity's `session_alive`, in one Redis round trip.
pub struct IdentitySessions {
    pub redis: ConnectionManager,
}

impl gateway::server::Sessions for IdentitySessions {
    fn knows(&self, handle: &str) -> bool {
        Handle::parse(handle).is_some()
    }

    fn alive<'a>(
        &'a self,
        handles: &'a [String],
    ) -> Pin<Box<dyn Future<Output = Result<Vec<bool>, String>> + Send + 'a>> {
        Box::pin(async move {
            let parsed: Vec<Option<Handle>> = handles.iter().map(|h| Handle::parse(h)).collect();
            let known: Vec<Handle> = parsed.iter().flatten().cloned().collect();
            let now = time::OffsetDateTime::now_utc();
            let answers = sessions::session_alive(&self.redis, &known, now, sessions::cutover())
                .await
                .map_err(|e| e.to_string())?;
            Ok(in_order(&parsed, answers))
        })
    }
}

/// One answer per handle, in order: a handle that doesn't parse was refused at the handshake, so here it's gone.
fn in_order(parsed: &[Option<Handle>], answers: Vec<bool>) -> Vec<bool> {
    let mut answers = answers.into_iter();
    parsed.iter().map(|p| p.is_some() && answers.next().unwrap_or(false)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unknown_handle_is_gone_and_the_rest_keep_their_order() {
        let java = Handle::parse("6f1c2a3b-0d4e-4f5a-8b6c-7d8e9f0a1b2c");
        let rust = Handle::parse(&format!("rs:{}", "a".repeat(64)));
        assert!(java.is_some() && rust.is_some());
        let parsed = vec![java, None, rust, Handle::parse("rs:short")];
        assert_eq!(in_order(&parsed, vec![false, true]), vec![false, false, true, false]);
        assert_eq!(in_order(&parsed, vec![true, false]), vec![true, false, false, false]);
        assert_eq!(in_order(&[], Vec::new()), Vec::<bool>::new());
    }
}
