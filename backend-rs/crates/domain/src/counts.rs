//! #1531: reaction counts in the order they were first given, as Java's `LinkedHashMap` keeps them: the first emoji
//! someone used comes first, and a new one goes last, so the row under a post doesn't reshuffle.

/// Counts by key, in insertion order; serialized as a JSON object in that order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OrderedCounts(Vec<(String, i64)>);

impl OrderedCounts {
    #[must_use]
    pub const fn new() -> Self {
        Self(Vec::new())
    }

    /// Adds to `key`'s count, keeping its place; a new key goes last.
    pub fn add(&mut self, key: String, n: i64) {
        match self.0.iter_mut().find(|(k, _)| *k == key) {
            Some((_, count)) => *count += n,
            None => self.0.push((key, n)),
        }
    }

    #[must_use]
    pub fn get(&self, key: &str) -> Option<i64> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, n)| *n)
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, i64)> {
        self.0.iter().map(|(k, n)| (k.as_str(), *n))
    }
}

#[cfg(feature = "serde")]
impl serde::Serialize for OrderedCounts {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for (k, n) in &self.0 {
            map.serialize_entry(k, n)?;
        }
        map.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_given_first_shown() {
        let mut c = OrderedCounts::new();
        c.add("🔥".into(), 2);
        c.add("👍".into(), 1);
        c.add("🔥".into(), 1);
        assert_eq!(c.get("🔥"), Some(3));
        #[cfg(feature = "serde")]
        assert_eq!(serde_json::to_string(&c).unwrap(), r#"{"🔥":3,"👍":1}"#);
    }
}
