//! The highlight package: leaf defaults, opt-in backgrounds, and context overrides.

use std::collections::{HashMap, HashSet};
use std::fmt;

use serde::Deserialize;
use serde_json::Value;

const FORMAT_PREFIX: &str = "et-highlight/";
const MIN_FORMAT_VERSION: u32 = 1;
const MAX_FORMAT_VERSION: u32 = 2;
/// `/1` row keys. `/2` adds `first`. A key outside the version's set is
/// refused: dropping it would make the row match more leaves.
const ROW_KEYS_V1: &[&str] = &[
    "parent",
    "field",
    "parent_field",
    "type",
    "ancestor",
    "scope",
];

#[derive(Debug)]
pub struct LoadError(String);

impl fmt::Display for LoadError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for LoadError {}

#[derive(Debug, Deserialize)]
#[serde(try_from = "String")]
struct PackageFormat(u32);

fn format_name(version: u32) -> String {
    format!("{FORMAT_PREFIX}{version}")
}

fn expected_formats() -> String {
    (MIN_FORMAT_VERSION..=MAX_FORMAT_VERSION)
        .map(|version| format!("`{}`", format_name(version)))
        .collect::<Vec<_>>()
        .join(" or ")
}

fn unknown_format(found: &str) -> String {
    format!(
        "unknown package format `{found}`; expected {}",
        expected_formats()
    )
}

impl TryFrom<String> for PackageFormat {
    type Error = String;

    fn try_from(found: String) -> Result<Self, Self::Error> {
        let Some(rest) = found.strip_prefix(FORMAT_PREFIX) else {
            return Err(unknown_format(&found));
        };
        let Ok(version) = rest.parse::<u32>() else {
            return Err(unknown_format(&found));
        };
        // Canonical spelling only: `et-highlight/01` parses as 1 and must
        // still refuse, or a `>= 2` check would accept it.
        if format_name(version) != found
            || !(MIN_FORMAT_VERSION..=MAX_FORMAT_VERSION).contains(&version)
        {
            return Err(unknown_format(&found));
        }
        Ok(Self(version))
    }
}

impl PackageFormat {
    fn allows_first(&self) -> bool {
        self.0 >= 2
    }
}

#[derive(Debug)]
pub struct ContextRule {
    pub parent: Option<String>,
    pub field: Option<String>,
    pub parent_field: Option<String>,
    pub kind: Option<String>,
    pub ancestor: Option<String>,
    /// ASCII bytes. `None` means the row does not look at the source.
    pub first: Option<Vec<u8>>,
    pub scope: String,
}

#[derive(Debug, Deserialize)]
#[serde(try_from = "RawPackage")]
pub struct Package {
    pub scopes: HashSet<String>,
    pub leaf: HashMap<String, String>,
    pub background: HashMap<String, String>,
    pub context: Vec<ContextRule>,
}

#[derive(Deserialize)]
struct RawPackage {
    #[serde(rename = "format")]
    format: PackageFormat,
    scopes: HashSet<String>,
    #[serde(default)]
    keyword: Vec<String>,
    #[serde(default)]
    operator: Vec<String>,
    #[serde(default)]
    punctuation: Vec<String>,
    #[serde(default)]
    leaf: HashMap<String, String>,
    #[serde(default)]
    background: HashMap<String, String>,
    #[serde(default)]
    context: Vec<Value>,
}

impl TryFrom<RawPackage> for Package {
    type Error = String;

    fn try_from(raw: RawPackage) -> Result<Self, Self::Error> {
        validate_scope_prefixes(&raw.scopes)?;

        let mut leaf = raw.leaf;
        for (scope, kinds) in [
            ("keyword", raw.keyword),
            ("operator", raw.operator),
            ("punctuation", raw.punctuation),
        ] {
            for kind in kinds {
                leaf.insert(kind, scope.to_owned());
            }
        }

        let context = parse_context(&raw.context, raw.format.allows_first())?;

        for scope in leaf
            .values()
            .chain(raw.background.values())
            .chain(context.iter().map(|rule| &rule.scope))
        {
            if !raw.scopes.contains(scope) {
                return Err(format!("emitted scope `{scope}` is not in `scopes`"));
            }
        }

        Ok(Self {
            scopes: raw.scopes,
            leaf,
            background: raw.background,
            context,
        })
    }
}

fn parse_context(rows: &[Value], allows_first: bool) -> Result<Vec<ContextRule>, String> {
    rows.iter()
        .enumerate()
        .map(|(index, row)| parse_row(row, index, allows_first))
        .collect()
}

fn parse_row(row: &Value, index: usize, allows_first: bool) -> Result<ContextRule, String> {
    let Some(object) = row.as_object() else {
        return Err(format!("context row {index} must be an object"));
    };
    let mut allowed: Vec<&str> = ROW_KEYS_V1.to_vec();
    if allows_first {
        allowed.push("first");
    }
    let mut unknown: Vec<&str> = object
        .keys()
        .map(String::as_str)
        .filter(|key| !allowed.contains(key))
        .collect();
    // Code-point order. UTF-8 byte order already is that. JS must use the
    // same order: UTF-16 `.sort()` puts U+10000 before U+E000.
    unknown.sort_unstable();
    if let Some(key) = unknown.first() {
        return Err(format!("context row {index}: unknown key `{key}`"));
    }

    let scope = match object.get("scope") {
        Some(Value::String(scope)) => scope.clone(),
        _ => return Err(format!("scope for context row {index} must be a string")),
    };
    let string_key = |name: &str| -> Result<Option<String>, String> {
        match object.get(name) {
            None => Ok(None),
            Some(Value::String(text)) => Ok(Some(text.clone())),
            Some(_) => Err(format!("`{name}` in context row {index} must be a string")),
        }
    };

    Ok(ContextRule {
        parent: string_key("parent")?,
        field: string_key("field")?,
        parent_field: string_key("parent_field")?,
        kind: string_key("type")?,
        ancestor: string_key("ancestor")?,
        first: match object.get("first") {
            None => None,
            Some(value) => Some(parse_first(value, index)?),
        },
        scope,
    })
}

/// `value` is the set, one ASCII character per allowed byte. A non-empty
/// check is the whole bound: there is no length, prefix, or pattern to
/// validate. Null is a value, not an omission — `Option<String>` would
/// drop it and the row would match every first byte.
fn parse_first(value: &Value, index: usize) -> Result<Vec<u8>, String> {
    let Some(raw) = value.as_str() else {
        return Err(format!(
            "context row {index}: `first` must be a string of ASCII bytes"
        ));
    };
    if raw.is_empty() {
        return Err(format!(
            "context row {index}: `first` must be a non-empty set of ASCII bytes"
        ));
    }
    let mut bytes = Vec::with_capacity(raw.len());
    for ch in raw.chars() {
        if !ch.is_ascii() {
            return Err(format!(
                "context row {index}: `first` must contain only ASCII bytes"
            ));
        }
        let mut encoded = [0; 1];
        ch.encode_utf8(&mut encoded);
        bytes.push(encoded[0]);
    }
    Ok(bytes)
}

/// serde appends ` at line N column M` to every data error. The refusal
/// text is the part both runtimes share; the location is this parser's.
fn bare_load_error(error: serde_json::Error) -> String {
    let text = error.to_string();
    if error.is_data() {
        if let Some((message, _)) = text.rsplit_once(" at line ") {
            return message.to_owned();
        }
    }
    text
}

fn validate_scope_prefixes(scopes: &HashSet<String>) -> Result<(), String> {
    for scope in scopes {
        if let Some((prefix, _)) = scope.rsplit_once('.') {
            if !scopes.contains(prefix) {
                return Err(format!(
                    "dotted scope `{scope}` requires prefix `{prefix}` in `scopes`"
                ));
            }
        }
    }
    Ok(())
}

impl Package {
    pub fn load(raw: &str) -> Result<Self, LoadError> {
        serde_json::from_str(raw).map_err(|error| LoadError(bare_load_error(error)))
    }

    pub(crate) fn empty() -> Self {
        Self {
            scopes: HashSet::new(),
            leaf: HashMap::new(),
            background: HashMap::new(),
            context: Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FORMAT: &str = "et-highlight/1";
    const FORMAT_V2: &str = "et-highlight/2";

    fn load(raw: serde_json::Value) -> Result<Package, LoadError> {
        Package::load(&raw.to_string())
    }

    #[test]
    fn loads_the_json_package_from_the_design() {
        let raw = include_str!("../../../languages/packages/json.highlight.json");
        let package = Package::load(raw).expect("shipped JSON package loads");
        assert!(package.scopes.contains("string.escape"));
        assert_eq!(package.leaf["string_content"], "string");
        assert_eq!(package.context.len(), 2);
        assert_eq!(package.context[0].parent.as_deref(), Some("string"));
        assert_eq!(package.context[0].field, None);
        assert_eq!(package.context[0].parent_field.as_deref(), Some("key"));
        assert_eq!(package.context[0].kind.as_deref(), Some("string_content"));
        assert_eq!(package.context[0].ancestor, None);
        assert_eq!(package.context[0].first, None);
        assert_eq!(package.context[1].kind.as_deref(), Some("\""));
        assert_eq!(package.context[1].scope, "property");
    }

    #[test]
    fn refuses_an_unknown_package_format() {
        let error = Package::load(r#"{"format":"et-highlight/3","scopes":[]}"#)
            .expect_err("future package must be refused");
        assert_eq!(
            error.to_string(),
            "unknown package format `et-highlight/3`; expected `et-highlight/1` or `et-highlight/2`"
        );
    }

    #[test]
    fn expands_sugar_in_order_with_later_lists_winning() {
        let package = load(serde_json::json!({
            "format": FORMAT,
            "scopes": ["base", "keyword", "operator", "punctuation"],
            "keyword": ["shared"],
            "operator": ["shared"],
            "punctuation": ["shared"],
            "leaf": { "shared": "base" }
        }))
        .expect("package loads");
        assert_eq!(package.leaf["shared"], "punctuation");
    }

    #[test]
    fn preserves_context_order() {
        let package = load(serde_json::json!({
            "format": FORMAT,
            "scopes": ["first", "second"],
            "context": [
                { "type": "name", "scope": "first" },
                { "type": "name", "scope": "second" }
            ]
        }))
        .expect("package loads");
        assert_eq!(package.context[0].scope, "first");
        assert_eq!(package.context[1].scope, "second");
    }

    #[test]
    fn refuses_every_kind_of_unlisted_emitted_scope() {
        for field in [
            "leaf",
            "background",
            "keyword",
            "operator",
            "punctuation",
            "context",
        ] {
            let mut raw = serde_json::json!({
                "format": FORMAT,
                "scopes": ["listed"]
            });
            raw[field] = match field {
                "leaf" => serde_json::json!({ "name": "missing" }),
                "background" => serde_json::json!({ "wrapper": "missing" }),
                "context" => serde_json::json!([{ "type": "name", "scope": "missing" }]),
                _ => serde_json::json!(["name"]),
            };
            let error = load(raw).expect_err("unlisted emitted scope must be refused");
            let missing = match field {
                "leaf" | "background" | "context" => "missing",
                other => other,
            };
            assert!(
                error
                    .to_string()
                    .contains(&format!("emitted scope `{missing}` is not in `scopes`")),
                "{field}: {error}"
            );
        }
    }

    #[test]
    fn accepts_only_complete_dotted_scope_prefix_chains() {
        load(serde_json::json!({
            "format": FORMAT,
            "scopes": ["string", "string.escape", "string.escape.unicode"]
        }))
        .expect("complete prefix chain loads");

        let error = load(serde_json::json!({
            "format": FORMAT,
            "scopes": ["string", "string.escape.unicode"]
        }))
        .expect_err("missing immediate prefix must be refused");
        assert!(
            error.to_string().contains(
                "dotted scope `string.escape.unicode` requires prefix `string.escape` in `scopes`"
            ),
            "{error}"
        );
    }

    #[test]
    fn loads_a_first_byte_set_as_ascii_bytes() {
        let package = load(serde_json::json!({
            "format": FORMAT_V2,
            "scopes": ["string", "number"],
            "context": [
                { "type": "literal", "first": "'", "scope": "string" },
                { "type": "literal", "first": "0123456789.", "scope": "number" }
            ]
        }))
        .expect("package loads");
        assert_eq!(package.context[0].first.as_deref(), Some(&[b'\''][..]));
        assert_eq!(
            package.context[1].first.as_deref(),
            Some(&b"0123456789."[..])
        );
    }

    #[test]
    fn refuses_malformed_first_and_unknown_row_keys_from_the_shared_fixture() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../languages/harness/fixtures/highlight/first-malformed.json"
        ))
        .expect("shared fixture parses");
        let scopes = fixture["scopes"].clone();
        for case in fixture["cases"].as_array().expect("cases") {
            let at = case["row"].as_u64().expect("row") as usize;
            let mut context = Vec::new();
            for _ in 0..at {
                context.push(fixture["valid_row"].clone());
            }
            let mut bad = serde_json::json!({ "type": "literal", "scope": "number" });
            bad["first"] = case["first"].clone();
            context.push(bad);
            let error = load(serde_json::json!({
                "format": fixture["format"],
                "scopes": scopes,
                "context": context
            }))
            .expect_err("malformed first must be refused");
            assert_eq!(
                error.to_string(),
                case["error"].as_str().expect("error text"),
                "{case}"
            );
        }
        for case in fixture["unknown_keys"].as_array().expect("unknown keys") {
            let error = load(serde_json::json!({
                "format": case["format"],
                "scopes": scopes,
                "context": [case["row"].clone()]
            }))
            .expect_err("unknown row key must be refused");
            assert_eq!(
                error.to_string(),
                case["error"].as_str().expect("error text"),
                "{case}"
            );
        }
    }
}
