//! What a token may do: an area of the API, read (GET and HEAD) or write (everything else). The names are the ones
//! tokens are issued with (Java's `ApiArea`), and a token's `X-Vc-Scopes` lists them.

use std::fmt;

macro_rules! scopes {
    ($($variant:ident = $name:literal,)*) => {
        /// One scope a token can carry.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub enum Scope {
            $($variant,)*
        }

        impl Scope {
            pub const ALL: &[Scope] = &[$(Scope::$variant,)*];

            #[must_use]
            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Scope::$variant => $name,)*
                }
            }

            /// The scope with this name, or `None` for a name this service doesn't know.
            #[must_use]
            pub fn parse(name: &str) -> Option<Self> {
                match name {
                    $($name => Some(Scope::$variant),)*
                    _ => None,
                }
            }
        }
    };
}

scopes! {
    ProfileRead = "profile:read",
    ProfileWrite = "profile:write",
    ClubsRead = "clubs:read",
    ClubsWrite = "clubs:write",
    ForumRead = "forum:read",
    ForumWrite = "forum:write",
    ChatRead = "chat:read",
    ChatWrite = "chat:write",
    EventsRead = "events:read",
    EventsWrite = "events:write",
    NotificationsRead = "notifications:read",
    NotificationsWrite = "notifications:write",
    SupportRead = "support:read",
    SupportWrite = "support:write",
    MediaRead = "media:read",
    MediaWrite = "media:write",
}

impl fmt::Display for Scope {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// The scopes a token carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Scopes(u16);

impl Scopes {
    /// From the space-separated list in `X-Vc-Scopes`. Names this service doesn't know are left out: a newer Java
    /// may issue scopes for areas that haven't moved here.
    #[must_use]
    pub fn parse_list(list: &str) -> Self {
        Self(list.split_ascii_whitespace().filter_map(Scope::parse).fold(0, |bits, s| bits | Self::bit(s)))
    }

    #[must_use]
    pub fn contains(self, scope: Scope) -> bool {
        self.0 & Self::bit(scope) != 0
    }

    pub fn iter(self) -> impl Iterator<Item = Scope> {
        Scope::ALL.iter().copied().filter(move |s| self.contains(*s))
    }

    fn bit(scope: Scope) -> u16 {
        1 << (scope as u16)
    }
}

impl FromIterator<Scope> for Scopes {
    fn from_iter<I: IntoIterator<Item = Scope>>(iter: I) -> Self {
        Self(iter.into_iter().fold(0, |bits, s| bits | Self::bit(s)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_round_trip() {
        assert_eq!(Scope::ALL.len(), 16);
        for s in Scope::ALL {
            assert_eq!(Scope::parse(s.as_str()), Some(*s));
        }
    }

    #[test]
    fn a_list_keeps_what_it_knows() {
        let s = Scopes::parse_list("clubs:write  profile:read future:read");
        assert!(s.contains(Scope::ClubsWrite) && s.contains(Scope::ProfileRead));
        assert!(!s.contains(Scope::ClubsRead));
        assert_eq!(s.iter().collect::<Vec<_>>(), vec![Scope::ProfileRead, Scope::ClubsWrite]);
        assert_eq!(Scopes::parse_list(""), Scopes::default());
    }

    #[test]
    fn the_names_are_javas() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../backend/src/main/java/pt/vclubroom/shared/security/ApiArea.java");
        let Ok(java) = std::fs::read_to_string(path) else {
            return;
        };
        let areas: Vec<String> = java
            .lines()
            .map(str::trim)
            .filter_map(|l| l.split_once('(').map(|(name, _)| name))
            .filter(|name| !name.is_empty() && name.chars().all(|c| c.is_ascii_uppercase() || c == '_'))
            .map(str::to_lowercase)
            .collect();
        let ours: Vec<&str> = Scope::ALL.iter().step_by(2).map(|s| s.as_str().trim_end_matches(":read")).collect();
        assert_eq!(ours, areas);
    }
}
