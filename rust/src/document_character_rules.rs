use std::collections::BTreeMap;

use links_notation::{LiNo, ParserConfig, parse_lino_to_links_with_config};

pub fn read_rules(source: &str) -> BTreeMap<String, Vec<LiNo<String>>> {
    parse_lino_to_links_with_config(source, &ParserConfig::without_comments())
        .expect("document character rules are valid Links Notation")
        .into_iter()
        .filter_map(|row| match row {
            LiNo::Link {
                id: Some(name),
                values,
            } => Some((name, values)),
            _ => None,
        })
        .collect()
}

pub fn word(row: &LiNo<String>) -> &str {
    match row {
        LiNo::Ref(word) | LiNo::Link { id: Some(word), .. } => word,
        LiNo::Link { id: None, .. } => panic!("a character rule word must have a name"),
    }
}

pub fn character_map(rows: &[LiNo<String>]) -> BTreeMap<String, String> {
    rows.iter()
        .map(|row| {
            let LiNo::Link { values, .. } = row else {
                panic!("a character rule must be a link");
            };
            let name = crate::lino_serialization::percent_decode(word(&values[0]))
                .expect("character rule names use UTF-8 percent encoding");
            let text = values[1..]
                .iter()
                .map(|scalar| {
                    char::from_u32(
                        u32::from_str_radix(word(scalar), 16).expect("a scalar is hexadecimal"),
                    )
                    .expect("a mapped scalar is valid Unicode")
                })
                .collect();
            (name, text)
        })
        .collect()
}
