//! Process roles (E61-S13, ARCHITECTURE.md §15): one binary, started as one or more roles. Each role starts only its
//! own routes and tasks; roles talk through PostgreSQL and Redis, never over HTTP to each other.

use std::collections::BTreeSet;
use std::fmt;

/// What a process runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Role {
    /// Every request/response route: the modular core. It serves the public routes too, as nginx's fallback when
    /// `public` is down.
    Api,
    /// Reads that need no session and are the same for everyone (`Access::Public`), micro-cached by nginx.
    Public,
    /// The outbox consumer and the periodic jobs.
    Worker,
    /// `/ws` and the realtime fan-out (from E61-S10).
    Gateway,
    /// Untrusted bytes and outbound fetches (from E61-S07).
    Media,
    /// The email outbox, over SMTP to the configured server only (E61-S08). In production it shares the media
    /// service, the only one with a way out; the heartbeat lists it on its own.
    Mail,
    /// Device pushes (E46-S01): posts to the browsers' push services only (`platform::egress::push_allowed`). Like
    /// mail, it shares the media service in production.
    Push,
}

impl Role {
    pub const ALL: [Self; 7] =
        [Self::Api, Self::Public, Self::Worker, Self::Gateway, Self::Media, Self::Mail, Self::Push];

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Api => "api",
            Self::Public => "public",
            Self::Worker => "worker",
            Self::Gateway => "gateway",
            Self::Media => "media",
            Self::Mail => "mail",
            Self::Push => "push",
        }
    }

    fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|r| r.as_str() == name)
    }
}

impl fmt::Display for Role {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The roles a process runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Roles(BTreeSet<Role>);

impl Roles {
    /// Every role in one process: development, tests, and an older compose file that starts the binary bare.
    #[must_use]
    pub fn all() -> Self {
        Self(Role::ALL.into_iter().collect())
    }

    /// The roles' names, for the heartbeat.
    #[must_use]
    pub fn names(&self) -> Vec<String> {
        self.0.iter().map(|r| r.as_str().to_owned()).collect()
    }

    #[must_use]
    pub fn has(&self, role: Role) -> bool {
        self.0.contains(&role)
    }

    /// `serve`'s arguments after the command: `--role <role>`, repeatable, or `--role all`. None: all roles.
    pub fn parse<I: IntoIterator<Item = String>>(args: I) -> Result<Self, String> {
        let mut roles = BTreeSet::new();
        let mut args = args.into_iter();
        while let Some(arg) = args.next() {
            let value = match arg.strip_prefix("--role=") {
                Some(v) => v.to_owned(),
                None if arg == "--role" => args.next().ok_or("--role needs a role")?,
                None => return Err(format!("unknown argument {arg:?}: serve takes --role <role>")),
            };
            if value == "all" {
                roles.extend(Role::ALL);
            } else {
                let names = Role::ALL.map(Role::as_str).join(", ");
                roles.insert(Role::parse(&value).ok_or(format!("unknown role {value:?}: one of {names}, or all"))?);
            }
        }
        Ok(if roles.is_empty() { Self::all() } else { Self(roles) })
    }
}

impl fmt::Display for Roles {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let names: Vec<&str> = self.0.iter().map(|r| r.as_str()).collect();
        f.write_str(&names.join(","))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Roles, String> {
        Roles::parse(args.iter().map(|a| (*a).to_owned()))
    }

    #[test]
    fn roles_from_the_command_line() {
        assert_eq!(parse(&[]).unwrap(), Roles::all(), "bare: everything");
        assert_eq!(parse(&["--role", "all"]).unwrap(), Roles::all());
        let two = parse(&["--role", "api", "--role=worker"]).unwrap();
        assert!(two.has(Role::Api) && two.has(Role::Worker) && !two.has(Role::Public));
        assert_eq!(two.to_string(), "api,worker");
        assert!(parse(&["--role", "web"]).unwrap_err().contains("unknown role"));
        assert!(parse(&["--role"]).is_err());
        assert!(parse(&["--verbose"]).is_err());
    }
}
