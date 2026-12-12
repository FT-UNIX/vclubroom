//! Email out (E61-S08): the `mail` role's way out, and the only code that opens an SMTP connection.
//!
//! The guard:
//! - it connects to the configured server only (`SMTP_HOST`:`SMTP_PORT`, Java's names). Nothing here takes a host
//!   from a request or a row;
//! - credentials go over TLS only: `SMTP_AUTH` needs `SMTP_STARTTLS` (port 587) or `SMTP_SSL` (465), checked at
//!   startup (without it, nothing is sent), and again before the login. Plain SMTP is only for a relay on the
//!   private network without a login (Mailpit);
//! - every step has a 5-second timeout, as Java's (`mail.smtp.*timeout`), so a slow provider never holds the sender;
//! - TLS is rustls with ring and Mozilla's roots, as the rest of the process ([`crate::tls`]).
//!
//! It answers each email with an [`Outcome`] whose text never includes the address (Java's stored the server's
//! own message, which often repeats it): the code and the step are enough to act on.
//!
//! Plain-text bodies, as Java's. Headers are encoded by lettre, so a title can't add one.

use std::time::Duration;

use lettre::address::Envelope;
use lettre::message::Mailbox;
use lettre::message::header::ContentType;
use lettre::transport::smtp::authentication::{Credentials, Mechanism};
use lettre::transport::smtp::client::{AsyncSmtpConnection, TlsParameters};
use lettre::transport::smtp::commands::{Data, Mail, Rcpt, Rset};
use lettre::transport::smtp::extension::ClientId;
use lettre::{Address, Message};

use crate::config::ConfigError;

/// Each step's limit: connecting, every command and its answer.
const TIMEOUT: Duration = Duration::from_secs(5);

/// One email: plain text, to one person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Email {
    pub to: String,
    pub sender: Sender,
    pub subject: String,
    pub text: String,
    /// Where to stop getting emails like this one, for the `List-Unsubscribe` header (#1019): optional mail only,
    /// never a security email. An address from the configuration, never from a request or a row.
    pub unsubscribe: Option<String>,
}

/// `List-Unsubscribe` (RFC 2369): `<https://…>`. One-click (`List-Unsubscribe-Post`) is #1045.
#[derive(Debug, Clone)]
struct ListUnsubscribe(String);

impl lettre::message::header::Header for ListUnsubscribe {
    fn name() -> lettre::message::header::HeaderName {
        lettre::message::header::HeaderName::new_from_ascii_str("List-Unsubscribe")
    }

    fn parse(s: &str) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Self(s.to_owned()))
    }

    fn display(&self) -> lettre::message::header::HeaderValue {
        lettre::message::header::HeaderValue::new(Self::name(), format!("<{}>", self.0))
    }
}

/// Which configured address it comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sender {
    /// `MAIL_FROM`.
    Default,
    /// `MAIL_SUPPORT_FROM`: emails about someone's support tickets (E17-S03).
    Support,
}

/// What became of one email.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// The server took it.
    Sent,
    /// The server refused this address for good (a 5xx answer to RCPT TO), or it isn't an address at all. Trying
    /// again won't help, unless the server refuses everyone (the caller's guard).
    Refused(String),
    /// Anything else: the server, the connection or the login. Worth another try later.
    Failed(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Security {
    /// Plain SMTP: a private relay without a login (Mailpit).
    None,
    /// STARTTLS, required: the connection is refused if the server doesn't offer it.
    StartTls,
    /// TLS from the first byte.
    Tls,
}

#[derive(Clone)]
struct Smtp {
    host: String,
    port: u16,
    security: Security,
    credentials: Option<Credentials>,
}

impl std::fmt::Debug for Smtp {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Smtp")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("security", &self.security)
            .field("login", &self.credentials.is_some())
            .finish()
    }
}

#[derive(Debug, Clone)]
enum Transport {
    Smtp(Smtp),
    /// `MAIL_TRANSPORT=log`: printed, never sent (offline development).
    Log,
    #[cfg(any(test, feature = "testing"))]
    Memory(std::sync::Arc<std::sync::Mutex<Memory>>),
}

/// The test transport's script and record.
#[cfg(any(test, feature = "testing"))]
#[derive(Debug, Default)]
pub struct Memory {
    pub sent: Vec<Email>,
    /// Addresses the "server" refuses.
    pub refuse: std::collections::HashSet<String>,
    /// While set, every email fails with this.
    pub failing: Option<String>,
}

/// The configured way out, and the addresses emails come from.
#[derive(Debug, Clone)]
pub struct Mailer {
    transport: Transport,
    from: Mailbox,
    support_from: Mailbox,
    reply_to: Option<Mailbox>,
}

fn flag(var: &impl Fn(&str) -> Option<String>, name: &'static str) -> Result<bool, ConfigError> {
    match var(name).map(|v| v.trim().to_ascii_lowercase()).as_deref() {
        None | Some("" | "false") => Ok(false),
        Some("true") => Ok(true),
        Some(other) => Err(ConfigError::Invalid(name, format!("{other:?} is neither true nor false"))),
    }
}

fn mailbox(var: &impl Fn(&str) -> Option<String>, name: &'static str, default: &str) -> Result<Mailbox, ConfigError> {
    let text = var(name).filter(|v| !v.trim().is_empty()).unwrap_or_else(|| default.to_owned());
    text.parse().map_err(|e| ConfigError::Invalid(name, format!("not an address: {e}")))
}

impl Mailer {
    /// Java's settings: `MAIL_TRANSPORT` (smtp or log), `SMTP_HOST`, `SMTP_PORT`, `SMTP_AUTH`, `SMTP_USER`,
    /// `SMTP_PASSWORD`, `SMTP_STARTTLS`, `SMTP_SSL`, `MAIL_FROM`, `MAIL_SUPPORT_FROM` and `MAIL_REPLY_TO`.
    ///
    /// # Errors
    /// A setting that isn't valid, or a login without TLS.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let from = mailbox(&var, "MAIL_FROM", "Clubroom <no-reply@localhost>")?;
        let support_from = mailbox(&var, "MAIL_SUPPORT_FROM", "Clubroom Support <support@localhost>")?;
        let reply_to = match var("MAIL_REPLY_TO").filter(|v| !v.trim().is_empty()) {
            Some(_) => Some(mailbox(&var, "MAIL_REPLY_TO", "")?),
            None => None,
        };
        let transport = match var("MAIL_TRANSPORT").unwrap_or_default().trim() {
            "" | "smtp" => Transport::Smtp(Self::smtp(&var)?),
            "log" => Transport::Log,
            other => return Err(ConfigError::Invalid("MAIL_TRANSPORT", format!("{other:?}: smtp or log"))),
        };
        Ok(Self { transport, from, support_from, reply_to })
    }

    fn smtp(var: &impl Fn(&str) -> Option<String>) -> Result<Smtp, ConfigError> {
        let host = var("SMTP_HOST").filter(|h| !h.trim().is_empty()).unwrap_or_else(|| "localhost".to_owned());
        let port = crate::config::number(var, "SMTP_PORT", 1025u16)?;
        let security = match (flag(var, "SMTP_STARTTLS")?, flag(var, "SMTP_SSL")?) {
            (false, false) => Security::None,
            (true, false) => Security::StartTls,
            (false, true) => Security::Tls,
            (true, true) => {
                return Err(ConfigError::Invalid("SMTP_SSL", "SMTP_STARTTLS and SMTP_SSL exclude each other".into()));
            }
        };
        let credentials = if flag(var, "SMTP_AUTH")? {
            if security == Security::None {
                return Err(ConfigError::Invalid(
                    "SMTP_AUTH",
                    "the login only goes over TLS: set SMTP_STARTTLS (port 587) or SMTP_SSL (465)".into(),
                ));
            }
            let user = var("SMTP_USER").filter(|u| !u.is_empty()).ok_or(ConfigError::Missing("SMTP_USER"))?;
            let password =
                var("SMTP_PASSWORD").filter(|p| !p.is_empty()).ok_or(ConfigError::Missing("SMTP_PASSWORD"))?;
            Some(Credentials::new(user, password))
        } else {
            None
        };
        Ok(Smtp { host, port, security, credentials })
    }

    /// A mailer that records instead of sending, for tests: its [`Memory`] says what it "sent" and scripts refusals
    /// and failures.
    ///
    /// # Panics
    /// Never: its addresses are constants.
    #[cfg(any(test, feature = "testing"))]
    #[must_use]
    pub fn memory() -> (Self, std::sync::Arc<std::sync::Mutex<Memory>>) {
        let memory = std::sync::Arc::new(std::sync::Mutex::new(Memory::default()));
        let mailer = Self {
            transport: Transport::Memory(memory.clone()),
            from: "Clubroom <no-reply@localhost>".parse().expect("an address"),
            support_from: "Clubroom Support <support@localhost>".parse().expect("an address"),
            reply_to: None,
        };
        (mailer, memory)
    }

    /// Where it sends, for the startup log: the host and port, or "log". Never the login.
    #[must_use]
    pub fn describe(&self) -> String {
        match &self.transport {
            Transport::Smtp(s) => {
                format!("{}:{} ({:?}, login: {})", s.host, s.port, s.security, s.credentials.is_some())
            }
            Transport::Log => "log".to_owned(),
            #[cfg(any(test, feature = "testing"))]
            Transport::Memory(_) => "memory".to_owned(),
        }
    }

    /// A run of emails over one connection, opened at the first one.
    #[must_use]
    pub fn session(&self) -> Session<'_> {
        Session { mailer: self, connection: None }
    }

    fn message(&self, email: &Email) -> Result<(Envelope, Vec<u8>), Outcome> {
        let to: Address = email.to.trim().parse().map_err(|_| Outcome::Refused("not an email address".into()))?;
        let from = match email.sender {
            Sender::Default => self.from.clone(),
            Sender::Support => self.support_from.clone(),
        };
        let mut builder = Message::builder().from(from).to(Mailbox::new(None, to)).subject(&email.subject);
        if let Some(reply_to) = &self.reply_to {
            builder = builder.reply_to(reply_to.clone());
        }
        if let Some(url) = email.unsubscribe.as_deref().filter(|u| !u.contains(['\r', '\n', '<', '>'])) {
            builder = builder.header(ListUnsubscribe(url.to_owned()));
        }
        let message = builder
            .header(ContentType::TEXT_PLAIN)
            .body(email.text.clone())
            .map_err(|e| Outcome::Failed(format!("the message can't be built: {}", kind_of(&e.to_string()))))?;
        Ok((message.envelope().clone(), message.formatted()))
    }
}

/// The first words of a lettre error that isn't an SMTP answer (they don't include addresses).
fn kind_of(error: &str) -> String {
    error.split(':').next().unwrap_or(error).chars().take(60).collect()
}

/// An SMTP failure as stored: the step and the server's code, or what went wrong on the way. Never the server's
/// text, which may repeat the address.
fn describe(step: &str, e: &lettre::transport::smtp::Error) -> String {
    if let Some(code) = e.status() {
        format!("{step}: the server answered {code}")
    } else if e.is_timeout() {
        format!("{step}: timed out")
    } else if e.is_tls() {
        format!("{step}: TLS failed")
    } else {
        format!("{step}: {}", kind_of(&e.to_string()))
    }
}

/// Emails over one connection. Dropping it closes the connection; [`Session::close`] says goodbye first.
pub struct Session<'a> {
    mailer: &'a Mailer,
    connection: Option<AsyncSmtpConnection>,
}

impl Session<'_> {
    /// Sends one email; a failure on the way leaves the next one a fresh connection.
    pub async fn send(&mut self, email: &Email) -> Outcome {
        let (envelope, bytes) = match self.mailer.message(email) {
            Ok(m) => m,
            Err(outcome) => return outcome,
        };
        match &self.mailer.transport {
            Transport::Smtp(smtp) => {
                let smtp = smtp.clone();
                self.smtp(&smtp, &envelope, &bytes).await
            }
            Transport::Log => {
                tracing::info!(to = %email.to, subject = %email.subject, "[mail] {}", email.text);
                Outcome::Sent
            }
            #[cfg(any(test, feature = "testing"))]
            Transport::Memory(memory) => {
                let mut memory = memory.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                if let Some(reason) = memory.failing.clone() {
                    Outcome::Failed(reason)
                } else if memory.refuse.contains(&email.to) {
                    Outcome::Refused("RCPT TO: the server answered 550".into())
                } else {
                    memory.sent.push(email.clone());
                    Outcome::Sent
                }
            }
        }
    }

    async fn smtp(&mut self, smtp: &Smtp, envelope: &Envelope, bytes: &[u8]) -> Outcome {
        let mut connection = match self.connection.take() {
            Some(c) if !c.has_broken() => c,
            _ => match connect(smtp).await {
                Ok(c) => c,
                Err(reason) => return Outcome::Failed(reason),
            },
        };
        let outcome = transaction(&mut connection, envelope, bytes).await;
        if !matches!(outcome, Outcome::Sent) && !connection.has_broken() {
            // Back to a clean state for the next email; if even that fails, the next one reconnects.
            if tokio::time::timeout(TIMEOUT, connection.command(Rset)).await.map_or(true, |r| r.is_err()) {
                return outcome;
            }
        }
        if !connection.has_broken() {
            self.connection = Some(connection);
        }
        outcome
    }

    /// QUIT, if a connection is open.
    pub async fn close(mut self) {
        if let Some(mut connection) = self.connection.take() {
            let _ = tokio::time::timeout(TIMEOUT, connection.quit()).await;
        }
    }
}

async fn connect(smtp: &Smtp) -> Result<AsyncSmtpConnection, String> {
    let hello = ClientId::Domain("clubroom".to_owned());
    let tls = || TlsParameters::new_rustls(smtp.host.clone()).map_err(|e| describe("TLS setup", &e));
    let implicit = if smtp.security == Security::Tls { Some(tls()?) } else { None };
    let mut connection =
        AsyncSmtpConnection::connect_tokio1((smtp.host.as_str(), smtp.port), Some(TIMEOUT), &hello, implicit, None)
            .await
            .map_err(|e| describe("connecting", &e))?;
    if smtp.security == Security::StartTls {
        // Required: lettre refuses when the server doesn't offer it, so nothing goes in the clear.
        connection.starttls(tls()?, &hello).await.map_err(|e| describe("STARTTLS", &e))?;
    }
    if let Some(credentials) = &smtp.credentials {
        debug_assert!(connection.is_encrypted(), "a login only over TLS (checked at startup)");
        if !connection.is_encrypted() {
            return Err("login: the connection isn't encrypted".into());
        }
        connection.auth(&[Mechanism::Plain, Mechanism::Login], credentials).await.map_err(|e| describe("login", &e))?;
    }
    Ok(connection)
}

/// MAIL FROM, RCPT TO, DATA and the message, each step on its own so a refused address is told from the rest.
async fn transaction(connection: &mut AsyncSmtpConnection, envelope: &Envelope, bytes: &[u8]) -> Outcome {
    let step = async |connection: &mut AsyncSmtpConnection, name: &str, command: String| match tokio::time::timeout(
        TIMEOUT,
        connection.command(command),
    )
    .await
    {
        Ok(Ok(_)) => Ok(()),
        Ok(Err(e)) => Err((e.is_permanent(), describe(name, &e))),
        Err(_) => Err((false, format!("{name}: timed out"))),
    };
    let Some(to) = envelope.to().first() else {
        return Outcome::Refused("no address".into());
    };
    let mail = Mail::new(envelope.from().cloned(), vec![]).to_string();
    if let Err((_, reason)) = step(connection, "MAIL FROM", mail).await {
        return Outcome::Failed(reason);
    }
    match step(connection, "RCPT TO", Rcpt::new(to.clone(), vec![]).to_string()).await {
        Ok(()) => {}
        Err((true, reason)) => return Outcome::Refused(reason),
        Err((false, reason)) => return Outcome::Failed(reason),
    }
    if let Err((_, reason)) = step(connection, "DATA", Data.to_string()).await {
        return Outcome::Failed(reason);
    }
    match tokio::time::timeout(TIMEOUT, connection.message(bytes)).await {
        Ok(Ok(_)) => Outcome::Sent,
        Ok(Err(e)) => Outcome::Failed(describe("the message", &e)),
        Err(_) => Outcome::Failed("the message: timed out".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::vars;

    #[test]
    fn a_login_needs_tls() {
        let plain = Mailer::from_vars(vars(&[("SMTP_AUTH", "true"), ("SMTP_USER", "u"), ("SMTP_PASSWORD", "p")]));
        assert!(plain.unwrap_err().to_string().contains("only goes over TLS"));
        let starttls = Mailer::from_vars(vars(&[
            ("SMTP_AUTH", "true"),
            ("SMTP_STARTTLS", "true"),
            ("SMTP_USER", "u"),
            ("SMTP_PASSWORD", "p"),
        ]))
        .unwrap();
        assert!(starttls.describe().contains("StartTls") && starttls.describe().contains("login: true"));
        let missing = Mailer::from_vars(vars(&[("SMTP_AUTH", "true"), ("SMTP_SSL", "true"), ("SMTP_USER", "u")]));
        assert!(matches!(missing, Err(ConfigError::Missing("SMTP_PASSWORD"))));
        let both = Mailer::from_vars(vars(&[("SMTP_STARTTLS", "true"), ("SMTP_SSL", "true")]));
        assert!(both.is_err());
    }

    #[test]
    fn the_defaults_are_mailpit_like_and_java_s_names() {
        let m = Mailer::from_vars(vars(&[])).unwrap();
        assert_eq!(m.describe(), "localhost:1025 (None, login: false)");
        assert_eq!(m.from.to_string(), "Clubroom <no-reply@localhost>");
        let log = Mailer::from_vars(vars(&[("MAIL_TRANSPORT", "log"), ("MAIL_FROM", "A <a@example.org>")])).unwrap();
        assert_eq!(log.describe(), "log");
        assert!(Mailer::from_vars(vars(&[("MAIL_TRANSPORT", "carrier pigeon")])).is_err());
        assert!(Mailer::from_vars(vars(&[("MAIL_FROM", "not an address")])).is_err());
        assert!(Mailer::from_vars(vars(&[("SMTP_AUTH", "maybe")])).is_err());
    }

    #[test]
    fn a_title_cannot_add_a_header_and_the_address_is_checked() {
        let (mailer, _) = Mailer::memory();
        let email = Email {
            to: "ana@example.org".into(),
            sender: Sender::Support,
            subject: "[Clubroom] Hi\r\nBcc: eve@example.org".into(),
            text: "Olá".into(),
            unsubscribe: None,
        };
        let (envelope, bytes) = mailer.message(&email).unwrap();
        let text = String::from_utf8(bytes).unwrap();
        assert!(!text.contains("\r\nBcc:"), "{text}");
        assert!(
            text.contains("From: \"Clubroom Support\" <support@localhost>") || text.contains("From: Clubroom Support")
        );
        assert_eq!(envelope.to().len(), 1);
        let bad = Email { to: "not an address".into(), ..email };
        assert_eq!(mailer.message(&bad).unwrap_err(), Outcome::Refused("not an email address".into()));
    }

    #[test]
    fn optional_mail_says_where_to_unsubscribe() {
        let (mailer, _) = Mailer::memory();
        let mut email = Email {
            to: "ana@example.org".into(),
            sender: Sender::Default,
            subject: "[Clubroom] Hi".into(),
            text: "Olá".into(),
            unsubscribe: Some("https://clubroom.example/settings/notifications".into()),
        };
        let text = String::from_utf8(mailer.message(&email).unwrap().1).unwrap();
        assert!(text.contains("\r\nList-Unsubscribe: <https://clubroom.example/settings/notifications>\r\n"), "{text}");
        assert!(!text.contains("List-Unsubscribe-Post"), "one-click is #1045");
        email.unsubscribe = None;
        let text = String::from_utf8(mailer.message(&email).unwrap().1).unwrap();
        assert!(!text.contains("List-Unsubscribe"), "{text}");
    }

    #[test]
    fn stored_errors_keep_only_the_first_words() {
        assert_eq!(kind_of("connection refused: os error 111"), "connection refused");
    }
}
