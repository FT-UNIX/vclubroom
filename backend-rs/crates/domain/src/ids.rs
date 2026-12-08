//! ID newtypes (ARCHITECTURE.md §5): a `UserId` can't be passed where a `TokenId` is wanted. Most keys in the schema
//! are UUIDs; the wire form is the UUID's hyphenated string, as in the Java API.

use std::fmt;
use std::str::FromStr;

use uuid::Uuid;

macro_rules! uuid_id {
    ($(#[$doc:meta])* $name:ident) => {
        $(#[$doc])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
        #[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize), serde(transparent))]
        pub struct $name(pub Uuid);

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.hyphenated().fmt(f)
            }
        }

        impl FromStr for $name {
            type Err = uuid::Error;
            fn from_str(s: &str) -> Result<Self, Self::Err> {
                Uuid::parse_str(s).map(Self)
            }
        }
    };
}

uuid_id!(
    /// A person's account.
    UserId
);
uuid_id!(
    /// A personal access token or an app's access token.
    TokenId
);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_as_the_hyphenated_uuid() {
        let id: UserId = "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa".parse().unwrap();
        assert_eq!(id.to_string(), "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa");
        assert!("not-a-uuid".parse::<TokenId>().is_err());
    }

    #[cfg(feature = "serde")]
    #[test]
    fn is_a_plain_string_on_the_wire() {
        let id: UserId = "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa".parse().unwrap();
        assert_eq!(serde_json::to_string(&id).unwrap(), "\"8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa\"");
    }
}
