//! Lenient readers for untyped JSON, mirroring the TypeScript `typeof` checks.

use serde_json::{Map, Value};

pub fn record(value: &Value) -> Option<&Map<String, Value>> {
    value.as_object()
}

pub fn str_of<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    map.get(key).and_then(Value::as_str)
}

/// A finite number, as JavaScript's `typeof x === "number" && Number.isFinite(x)`.
pub fn num_of(map: &Map<String, Value>, key: &str) -> Option<f64> {
    map.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}

pub fn bool_of(map: &Map<String, Value>, key: &str) -> Option<bool> {
    map.get(key).and_then(Value::as_bool)
}

/// JavaScript's `Math.round`: halves round up, towards +infinity.
pub fn js_round(value: f64) -> i64 {
    (value + 0.5).floor() as i64
}

pub fn clamp_round(value: f64, min: i64, max: i64) -> i64 {
    js_round(value).clamp(min, max)
}

/// The first `max` UTF-16 code units, as JavaScript's `slice(0, max)` counts them.
pub fn slice_chars(text: &str, max: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for ch in text.chars() {
        units += ch.len_utf16();
        if units > max {
            break;
        }
        out.push(ch);
    }
    out
}
