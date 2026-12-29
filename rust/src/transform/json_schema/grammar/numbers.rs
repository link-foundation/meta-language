//! Decimal intervals as compact choices over equal-width digit strings.

use super::{IMPOSSIBLE, quote, repeat, union};
use serde_json::Value;

fn interval(low: &str, high: &str) -> String {
    if low == high {
        return quote(low);
    }
    let (a, b) = (low.as_bytes()[0], high.as_bytes()[0]);
    let n = low.len() - 1;
    if a == b {
        return format!("{} {}", quote(&low[..1]), interval(&low[1..], &high[1..]));
    }
    let band = |x: u8, y: u8| {
        format!(
            "[{}-{}] {}",
            char::from(x),
            char::from(y),
            repeat("digit", n, Some(n))
        )
    };
    if n == 0 || low[1..].bytes().all(|c| c == b'0') && high[1..].bytes().all(|c| c == b'9') {
        return band(a, b);
    }
    let mut parts = vec![format!(
        "{} {}",
        quote(&low[..1]),
        interval(&low[1..], &"9".repeat(n))
    )];
    if a + 1 < b {
        parts.push(band(a + 1, b - 1));
    }
    parts.push(format!(
        "{} {}",
        quote(&high[..1]),
        interval(&"0".repeat(n), &high[1..])
    ));
    union(&parts)
}

fn naturals(low: i64, high: Option<i64>) -> Vec<String> {
    if high.is_some_and(|n| low > n) {
        return Vec::new();
    }
    let mut parts = Vec::new();
    let first = low.to_string().len();
    let last = high.unwrap_or(low).to_string().len();
    for size in first..=last {
        let begin = if size == first {
            low.to_string()
        } else {
            format!("1{}", "0".repeat(size - 1))
        };
        let finish = high
            .filter(|_| size == last)
            .map_or_else(|| "9".repeat(size), |n| n.to_string());
        parts.push(interval(&begin, &finish));
    }
    if high.is_none() {
        parts.push(format!("[1-9] {}", repeat("digit", last, None)));
    }
    parts
}

fn fraction(bound: f64) -> Result<String, String> {
    if bound != 0.0 && bound.abs() < 0.000_001 {
        return Err("exponential fractional bound".into());
    }
    Ok(bound
        .to_string()
        .split_once('.')
        .map_or_else(String::new, |(_, digits)| digits.to_owned()))
}

fn fractions(
    terms: &mut Vec<String>,
    prefix: &str,
    left: &str,
    right: &str,
    open_min: bool,
    open_max: bool,
) -> Result<(), String> {
    let width = left.len().max(right.len());
    if width == 0 {
        return Ok(());
    }
    let decimal = |digits: &str| {
        format!("{digits:0<width$}")
            .parse::<u128>()
            .map_err(|e| e.to_string())
    };
    let from = decimal(left)?;
    let power = |digits: usize| {
        u32::try_from(digits)
            .map(|n| 10_u128.pow(n))
            .map_err(|e| e.to_string())
    };
    let until = if right.is_empty() {
        power(width)?
    } else {
        decimal(right)?
    };
    for size in 1..=width {
        let scale = power(width - size)?;
        let a = (from + u128::from(open_min)).div_ceil(scale);
        let b = (until - u128::from(open_max || right.is_empty())) / scale;
        if a <= b {
            let band = interval(&format!("{a:0size$}"), &format!("{b:0size$}"));
            terms.push(format!(r#"{prefix} {band} "0"*"#));
        }
    }
    if from < until {
        let band = interval(
            &format!("{from:0width$}"),
            &format!("{:0width$}", until - 1),
        );
        terms.push(format!("{prefix} {band} digit* [1-9] digit*"));
    }
    Ok(())
}

// Finite bounds were checked against the safe integer range, and the
// unbounded lower end saturates before clamping to zero.
#[allow(clippy::cast_possible_truncation)]
fn half(
    terms: &mut Vec<String>,
    sign: &str,
    min: f64,
    max: f64,
    open_min: bool,
    open_max: bool,
    domain: &str,
) -> Result<(), String> {
    if max < 0.0 || min > max {
        return Ok(());
    }
    let lower = min.floor() as i64;
    let upper = max.is_finite().then(|| max.floor() as i64);
    let first = i64::from(!sign.is_empty()).max(if open_min {
        lower + 1
    } else {
        min.ceil() as i64
    });
    let last = if open_max {
        Some(max.ceil() as i64 - 1)
    } else {
        upper
    };
    if domain != "fraction" {
        for item in naturals(first, last) {
            terms.push(format!("{sign}{item}"));
        }
    }
    if domain == "integer" {
        return Ok(());
    }
    for item in naturals(0.max(min.ceil() as i64), upper.map(|n| n - 1)) {
        terms.push(format!(r#"{sign}{item} "." digit* [1-9] digit*"#));
    }
    let mut units = vec![lower];
    if let Some(unit) = upper
        && unit != lower
    {
        units.push(unit);
    }
    for unit in units {
        if unit < 0 || upper == Some(unit) && max.fract() == 0.0 {
            continue;
        }
        let left = if unit == lower {
            fraction(min)?
        } else {
            String::new()
        };
        let right = if upper == Some(unit) {
            fraction(max)?
        } else {
            String::new()
        };
        fractions(
            terms,
            &format!("{sign}{}", quote(&format!("{unit}."))),
            &left,
            &right,
            open_min && unit == lower || domain == "fraction" && left.is_empty(),
            open_max,
        )?;
    }
    Ok(())
}

pub(super) fn body(rule: &Value, domain: &str) -> Result<String, String> {
    let minimum = rule["minimum"].as_f64().unwrap_or(f64::NEG_INFINITY);
    let maximum = rule["maximum"].as_f64().unwrap_or(f64::INFINITY);
    let exclusive_min = rule["exclusiveMinimum"].as_f64();
    let exclusive_max = rule["exclusiveMaximum"].as_f64();
    let low = minimum.max(exclusive_min.unwrap_or(f64::NEG_INFINITY));
    let high = maximum.min(exclusive_max.unwrap_or(f64::INFINITY));
    if !low.is_finite() && !high.is_finite() {
        return Ok(if domain == "fraction" {
            r#"integer "." digit* [1-9] digit*"#.into()
        } else {
            domain.into()
        });
    }
    if [low, high]
        .iter()
        .any(|x| x.is_finite() && x.abs() > 9_007_199_254_740_991.0)
    {
        return Err("numeric bound outside safe range".into());
    }
    let open_min = exclusive_min.is_some_and(|x| x >= minimum);
    let open_max = exclusive_max.is_some_and(|x| x <= maximum);
    let mut terms = Vec::new();
    half(&mut terms, "", low, high, open_min, open_max, domain)?;
    half(
        &mut terms, r#""-" "#, -high, -low, open_max, open_min, domain,
    )?;
    if terms.is_empty() {
        return Ok(IMPOSSIBLE.into());
    }
    Ok(union(&terms))
}

// Count integer and non-integer coverage separately between endpoints.
pub(super) fn exclusive(
    branches: &[Value],
    accepts: impl Fn(&Value) -> Result<bool, String>,
) -> Result<Option<String>, String> {
    let mut cuts = vec![f64::NEG_INFINITY, f64::INFINITY];
    for item in branches {
        if !matches!(item["type"].as_str(), Some("number" | "integer"))
            || ["$ref", "enum", "const", "anyOf", "oneOf"]
                .iter()
                .any(|key| item.get(*key).is_some())
        {
            return Ok(None);
        }
        for key in ["minimum", "exclusiveMinimum", "maximum", "exclusiveMaximum"] {
            if let Some(bound) = item[key].as_f64() {
                cuts.push(bound);
            }
        }
    }
    cuts.sort_by(f64::total_cmp);
    cuts.dedup();
    let mut terms = Vec::new();
    for pair in cuts.windows(2) {
        let (low, high) = (pair[0], pair[1]);
        if low.is_finite() && accepts(&Value::from(low))? {
            terms.push(quote(&low.to_string()));
        }
        let mut active = 0;
        let mut numbers = 0;
        for item in branches {
            if ["minimum", "exclusiveMinimum"]
                .iter()
                .all(|key| item[*key].as_f64().is_none_or(|n| n <= low))
                && ["maximum", "exclusiveMaximum"]
                    .iter()
                    .all(|key| item[*key].as_f64().is_none_or(|n| n >= high))
            {
                active += 1;
                numbers += usize::from(item["type"] == "number");
            }
        }
        let domain = match (active, numbers) {
            (1, 0) => "integer",
            (1, 1) => "number",
            (_, 1) => "fraction",
            _ => continue,
        };
        let mut interval = serde_json::Map::new();
        if low.is_finite() {
            interval.insert("exclusiveMinimum".into(), Value::from(low));
        }
        if high.is_finite() {
            interval.insert("exclusiveMaximum".into(), Value::from(high));
        }
        terms.push(body(&Value::Object(interval), domain)?);
    }
    Ok(Some(if terms.is_empty() {
        IMPOSSIBLE.into()
    } else {
        union(&terms)
    }))
}
