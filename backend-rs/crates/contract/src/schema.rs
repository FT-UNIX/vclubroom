//! Response bodies against Java's `OpenAPI` document (`routes/java-openapi.json`), made strict: every property a schema
//! lists must be present, because Java writes nulls rather than leaving fields out, and a value may be null unless
//! the schema marks the property required. Extra properties pass: additions are allowed (ARCHITECTURE.md §9).

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

use reqwest::Method;
use serde_json::{Map, Value, json};

/// Java's document, as committed. `JavaOpenApiSnapshotIntegrationTests` keeps it equal to the live one.
pub const JAVA_OPENAPI: &str = include_str!("../../../routes/java-openapi.json");

pub static DOCUMENT: LazyLock<Value> =
    LazyLock::new(|| serde_json::from_str(JAVA_OPENAPI).expect("the snapshot is JSON"));

/// The components, made strict once.
static STRICT_COMPONENTS: LazyLock<Value> = LazyLock::new(|| {
    let mut components = DOCUMENT["components"].clone();
    strict(&mut components);
    components
});

type Key = (String, String, u16);
static VALIDATORS: LazyLock<Mutex<HashMap<Key, Option<std::sync::Arc<jsonschema::Validator>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Checks `body` against the schema for this operation's `status` response. Statuses the document doesn't describe
/// (errors, 204) have nothing to check here: problems are checked by code.
pub fn check(method: &Method, template: &str, status: u16, body: &Value) -> Result<(), String> {
    let operation = &DOCUMENT["paths"][template][method.as_str().to_ascii_lowercase()];
    if operation.is_null() {
        return Err(format!("Java's document has no {method} {template}"));
    }
    let key = (method.to_string(), template.to_owned(), status);
    let validator = {
        let mut cache = VALIDATORS.lock().expect("the cache");
        cache.entry(key).or_insert_with(|| response_schema(operation, status).map(compile)).clone()
    };
    let Some(validator) = validator else {
        return Ok(());
    };
    let errors: Vec<String> =
        validator.iter_errors(body).map(|e| format!("  at {}: {}", e.instance_path(), e)).take(20).collect();
    if errors.is_empty() { Ok(()) } else { Err(errors.join("\n")) }
}

fn response_schema(operation: &Value, status: u16) -> Option<Value> {
    let response = operation["responses"].get(status.to_string()).or_else(|| operation["responses"].get("default"))?;
    let content = response.get("content")?.as_object()?;
    content.values().find_map(|media| media.get("schema").cloned())
}

fn compile(mut schema: Value) -> std::sync::Arc<jsonschema::Validator> {
    strict(&mut schema);
    let mut root = Map::new();
    root.insert("$schema".into(), json!("https://json-schema.org/draft/2020-12/schema"));
    root.insert("allOf".into(), json!([schema]));
    root.insert("components".into(), STRICT_COMPONENTS.clone());
    std::sync::Arc::new(jsonschema::validator_for(&Value::Object(root)).expect("Java's schema compiles"))
}

/// Every object schema with properties: all of them required, and those Java didn't mark required may be null.
fn strict(schema: &mut Value) {
    match schema {
        Value::Object(map) => {
            let required: Vec<String> = map
                .get("required")
                .and_then(Value::as_array)
                .map(|r| r.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
                .unwrap_or_default();
            let mut names = None;
            if let Some(Value::Object(properties)) = map.get_mut("properties") {
                names = Some(properties.keys().cloned().collect::<Vec<_>>());
                for (name, property) in properties.iter_mut() {
                    strict(property);
                    if !required.contains(name) {
                        *property = json!({ "anyOf": [property.take(), { "type": "null" }] });
                    }
                }
            }
            if let Some(names) = names {
                map.insert("required".into(), json!(names));
            }
            for (key, value) in map.iter_mut() {
                if key != "properties" && key != "required" {
                    strict(value);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(strict),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_status_needs_every_field_and_allows_nulls_and_additions() {
        let ok = json!({ "mode": "AUTO", "text": null, "emoji": null, "expiresAt": null, "busyUntil": null, "duration": null, "extra": 1 });
        assert_eq!(check(&Method::GET, "/api/me/status", 200, &ok), Ok(()));
        let missing = json!({ "mode": "AUTO" });
        assert!(check(&Method::GET, "/api/me/status", 200, &missing).unwrap_err().contains("required"));
        let wrong =
            json!({ "mode": 7, "text": null, "emoji": null, "expiresAt": null, "busyUntil": null, "duration": null });
        assert!(check(&Method::GET, "/api/me/status", 200, &wrong).is_err());
    }

    #[test]
    fn nested_refs_are_strict_too() {
        let item =
            json!({ "userId": "8a7f8f62-0d3c-4bb2-9a3c-2f9c3ad1e0aa", "state": "ONLINE", "text": null, "emoji": null });
        let err = check(&Method::GET, "/api/presence", 200, &json!([item])).unwrap_err();
        assert!(err.contains("expiresAt"), "{err}");
    }

    #[test]
    fn undocumented_statuses_and_unknown_operations() {
        assert_eq!(check(&Method::GET, "/api/me/status", 401, &Value::Null), Ok(()));
        assert!(check(&Method::DELETE, "/api/me/status", 200, &Value::Null).is_err());
    }
}
