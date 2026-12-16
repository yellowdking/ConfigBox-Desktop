use std::fmt;

use indexmap::IndexMap;
use serde::de::{Deserializer, MapAccess, SeqAccess, Visitor};
use serde::Deserialize;
use serde_yaml_ng::{Mapping, Number, Value};

pub type YamlMap = IndexMap<String, Value>;

pub fn str_key(s: &str) -> Value {
    Value::String(s.to_string())
}

/// Lenient YAML Value wrapper that tolerates duplicate keys in mappings (last-value-wins),
/// matching SnakeYAML's `isAllowDuplicateKeys = true` behavior for real-world Clash configs.
struct LenientValue(Value);

impl<'de> Deserialize<'de> for LenientValue {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        struct LenientVisitor;

        impl<'de> Visitor<'de> for LenientVisitor {
            type Value = LenientValue;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("any valid YAML value")
            }

            fn visit_bool<E>(self, v: bool) -> Result<Self::Value, E> {
                Ok(LenientValue(Value::Bool(v)))
            }

            fn visit_i64<E>(self, v: i64) -> Result<Self::Value, E> {
                Ok(LenientValue(Value::Number(Number::from(v))))
            }

            fn visit_u64<E>(self, v: u64) -> Result<Self::Value, E> {
                Ok(LenientValue(Value::Number(Number::from(v))))
            }

            fn visit_f64<E>(self, v: f64) -> Result<Self::Value, E> {
                Ok(LenientValue(Value::Number(Number::from(v))))
            }

            fn visit_str<E>(self, v: &str) -> Result<Self::Value, E> {
                Ok(LenientValue(Value::String(v.to_string())))
            }

            fn visit_string<E>(self, v: String) -> Result<Self::Value, E> {
                Ok(LenientValue(Value::String(v)))
            }

            fn visit_unit<E>(self) -> Result<Self::Value, E> {
                Ok(LenientValue(Value::Null))
            }

            fn visit_none<E>(self) -> Result<Self::Value, E> {
                Ok(LenientValue(Value::Null))
            }

            fn visit_some<D>(self, deserializer: D) -> Result<Self::Value, D::Error>
            where
                D: Deserializer<'de>,
            {
                Deserialize::deserialize(deserializer)
            }

            fn visit_seq<A>(self, mut seq: A) -> Result<Self::Value, A::Error>
            where
                A: SeqAccess<'de>,
            {
                let mut elements = Vec::new();
                while let Some(elem) = seq.next_element::<LenientValue>()? {
                    elements.push(elem.0);
                }
                Ok(LenientValue(Value::Sequence(elements)))
            }

            fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
            where
                A: MapAccess<'de>,
            {
                let mut out = Mapping::new();
                while let Some((k, v)) = map.next_entry::<LenientValue, LenientValue>()? {
                    out.insert(k.0, v.0);
                }
                Ok(LenientValue(Value::Mapping(out)))
            }
        }

        deserializer.deserialize_any(LenientVisitor)
    }
}

pub fn parse_any(text: &str) -> Result<Value, String> {
    let trimmed = text.trim_start_matches('\u{FEFF}').trim();
    if trimmed.is_empty() {
        return Ok(Value::Null);
    }

    match serde_yaml_ng::from_str::<Value>(trimmed) {
        Ok(mut val) => {
            let _ = val.apply_merge();
            Ok(val)
        }
        Err(first_err) => match serde_yaml_ng::from_str::<LenientValue>(trimmed) {
            Ok(LenientValue(mut val)) => {
                let _ = val.apply_merge();
                Ok(val)
            }
            Err(_) => Err(first_err.to_string()),
        },
    }
}

pub fn parse_all(text: &str) -> Result<Vec<Value>, String> {
    let trimmed = text.trim_start_matches('\u{FEFF}').trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    let mut docs = Vec::new();
    for doc in serde_yaml_ng::Deserializer::from_str(trimmed) {
        let LenientValue(mut val) =
            LenientValue::deserialize(doc).map_err(|e| e.to_string())?;
        let _ = val.apply_merge();
        if !val.is_null() {
            docs.push(val);
        }
    }
    Ok(docs)
}

pub fn parse_map(text: &str) -> Result<YamlMap, String> {
    let val = parse_any(text)?;
    match val {
        Value::Null => Ok(IndexMap::new()),
        Value::Mapping(m) => Ok(mapping_to_yaml_map(&m)),
        _ => Err("YAML 顶层结构必须是键值对映射 (Map)".to_string()),
    }
}

pub fn dump_value(val: &Value) -> String {
    if val.is_null() {
        return String::new();
    }
    match serde_yaml_ng::to_string(val) {
        Ok(s) => {
            let body = s.strip_prefix("---\n").unwrap_or(&s).trim_end();
            if body.is_empty() {
                String::new()
            } else {
                format!("{body}\n")
            }
        }
        Err(_) => String::new(),
    }
}

pub fn dump_map(map: &YamlMap) -> String {
    if map.is_empty() {
        return String::new();
    }
    let val = map_to_value(map);
    dump_value(&val)
}

pub fn value_to_map(val: &Value) -> Option<YamlMap> {
    match val {
        Value::Mapping(m) => Some(mapping_to_yaml_map(m)),
        _ => None,
    }
}

pub fn map_to_value(map: &YamlMap) -> Value {
    let mut out = Mapping::with_capacity(map.len());
    for (k, v) in map {
        out.insert(str_key(k), v.clone());
    }
    Value::Mapping(out)
}

fn mapping_to_yaml_map(mapping: &Mapping) -> YamlMap {
    let mut out = IndexMap::with_capacity(mapping.len());
    for (k, v) in mapping {
        if let Some(key_str) = key_to_string(k) {
            out.insert(key_str, v.clone());
        }
    }
    out
}

fn key_to_string(val: &Value) -> Option<String> {
    match val {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => serde_yaml_ng::to_string(val)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
    }
}

pub fn val_to_string(val: Option<&Value>) -> Option<String> {
    match val? {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

pub fn val_to_bool(val: Option<&Value>) -> Option<bool> {
    match val? {
        Value::Bool(b) => Some(*b),
        Value::String(s) => match s.trim().to_ascii_lowercase().as_str() {
            "true" => Some(true),
            "false" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

pub fn val_to_u16(val: Option<&Value>) -> Option<u16> {
    match val? {
        Value::Number(n) => n.as_u64().and_then(|v| u16::try_from(v).ok()),
        Value::String(s) => s.trim().parse::<u16>().ok(),
        _ => None,
    }
}

pub fn val_to_u32(val: Option<&Value>) -> Option<u32> {
    match val? {
        Value::Number(n) => n.as_u64().and_then(|v| u32::try_from(v).ok()),
        Value::String(s) => s.trim().parse::<u32>().ok(),
        _ => None,
    }
}
