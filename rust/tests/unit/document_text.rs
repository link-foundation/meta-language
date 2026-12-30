use meta_language::{
    BlockNode, DocumentText, DocumentTextOptions, LinkId, LinkNetwork, LinkType, ParseConfiguration,
};
use serde_json::Value;

use super::super::{issue_195_observations as observations, project_data};

const FIXTURE_PATH: &str = "parity/fixtures/document-text.lino";
const FIXTURE: &str = include_str!("../../../parity/fixtures/document-text.lino");

fn fixture() -> Value {
    project_data::read_project_data(FIXTURE).expect("document text fixture is valid Links data")
}

fn string<'a>(fixture: &'a Value, key: &str) -> &'a str {
    fixture[key].as_str().expect("string fixture value")
}

fn bytes(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|start| u8::from_str_radix(&hex[start..start + 2], 16).expect("fixture hex byte"))
        .collect()
}

fn coverage(projection: &DocumentText, source_length: usize, monotone: bool) {
    let mut output_end = 0;
    let (mut source_start, mut source_end) = (0, 0);
    for span in &projection.map {
        assert_eq!(span.text_start, output_end);
        assert!(span.text_end > span.text_start);
        assert!(span.source_start <= span.source_end && span.source_end <= source_length);
        if monotone {
            assert!(span.source_start >= source_start);
            assert!(span.source_end >= source_end);
        }
        output_end = span.text_end;
        source_start = span.source_start;
        source_end = span.source_end;
    }
    assert_eq!(output_end, projection.text.len());
}

fn record(requirement_id: &str, fixture_id: &str, assertion: &str, test_name: &str) {
    observations::record_in_native_test_artifacts(&observations::Observation {
        requirement_id,
        suffix: "behavior",
        fixture_id,
        fixture_file: FIXTURE_PATH,
        assertions: &[assertion],
        test_name,
    });
}

#[test]
fn html_visible_text_decodes_entities_and_maps_original_bytes() {
    let fixture = fixture();
    let html = &fixture["html"];
    let source = string(html, "source");
    let network =
        LinkNetwork::parse_document_bytes(source.as_bytes(), "HTML", ParseConfiguration::default())
            .unwrap();
    assert_eq!(network.reconstruct_text(), source);
    assert_eq!(network.reconstruct_bytes(), source.as_bytes());
    let alternate = DocumentTextOptions {
        replace_nonbreaking_spaces: true,
        block_separator: "|",
        list_bullet: "• ",
        ..DocumentTextOptions::default()
    };
    for (options, expected) in [
        (DocumentTextOptions::default(), string(html, "text")),
        (alternate, string(html, "alternate")),
    ] {
        let projection = network.visible_text(options);
        assert_eq!(projection.text, expected);
        coverage(&projection, source.len(), true);
        for (output, spelling) in [
            ("🚀", "&#x1F680;"),
            ("≂̸", "&NotEqualTilde;"),
            ("Привет", "Привет"),
        ] {
            let start = expected.find(output).unwrap();
            let span = projection
                .map
                .iter()
                .find(|span| span.text_start == start)
                .unwrap();
            assert_eq!(&source[span.source_start..span.source_end], spelling);
        }
        let gap_start = source.find(" &mdash;").unwrap();
        let text_start = "Привет".len();
        let gap = projection
            .map
            .iter()
            .find(|span| span.text_start == text_start)
            .unwrap();
        assert_eq!(gap.text_end, text_start + 1);
        assert_eq!(
            (gap.source_start, gap.source_end),
            (gap_start, gap_start + 1)
        );
    }
    let network = LinkNetwork::parse(
        "<p> a   b &amp; </p>",
        "HTML",
        ParseConfiguration::default(),
    );
    let literal = DocumentTextOptions {
        collapse_whitespace: false,
        decode_entities: false,
        ..DocumentTextOptions::default()
    };
    assert_eq!(network.visible_text(literal).text, " a   b &amp; ");
    let name =
        "pdf_grammar::document_text::html_visible_text_decodes_entities_and_maps_original_bytes";
    record(
        "I195-DOCUMENT-HTML-TEXT",
        "document-text:html",
        "htmlVisibleTextAndOptions",
        name,
    );
    record(
        "I195-DOCUMENT-TEXT-OFFSETS-HTML",
        "document-text:html",
        "documentTextByteOffsets",
        name,
    );
}

#[test]
fn pdf_visible_text_decodes_fonts_and_preserves_binary_source() {
    let fixture = fixture();
    let pdf = &fixture["pdf"];
    let source = bytes(string(pdf, "bytes"));
    assert!(source.contains(&0));
    let network =
        LinkNetwork::parse_document_bytes(&source, "PDF", ParseConfiguration::default()).unwrap();
    assert!(network.verify_full_match(None).is_clean());
    assert_eq!(network.reconstruct_bytes(), source);
    let root = network
        .links()
        .find(|link| {
            link.metadata().link_type() == Some(LinkType::Syntax)
                && link.metadata().term() == Some("pdf_file")
        })
        .unwrap();
    assert_eq!(
        root.metadata().span().unwrap().byte_range().end(),
        source.len()
    );
    let projection = network.visible_text(DocumentTextOptions::default());
    assert_eq!(projection.text, string(pdf, "text"));
    coverage(&projection, source.len(), false);
    let restored = LinkNetwork::from_lino(&network.to_lino()).unwrap();
    assert_eq!(restored.reconstruct_bytes(), source);
    assert_eq!(
        restored.visible_text(DocumentTextOptions::default()),
        projection
    );
    let first = &projection.map[0];
    let origin = first.origin.as_ref().unwrap();
    assert_eq!(
        (origin.name.as_str(), origin.start, origin.end),
        ("PDF stream", 13, 35)
    );
    assert_eq!(source[first.source_start], 0x78);
    let derived = |network: &LinkNetwork| {
        network
            .links()
            .filter(|link| {
                link.metadata().link_type() == Some(LinkType::Semantic)
                    && link.metadata().term() == Some("content_stream")
            })
            .map(meta_language::Link::id)
            .collect::<Vec<_>>()
    };
    assert!(derived(&network).into_iter().any(|id| {
        network
            .link(id)
            .unwrap()
            .references()
            .iter()
            .filter_map(|id| network.link(*id))
            .any(|link| link.metadata().term() == Some("stream_data"))
    }));
    let configuration = ParseConfiguration::default().with_document_stream_decoding(false);
    let opt_out = LinkNetwork::parse_document_bytes(&source, "pdf", configuration).unwrap();
    assert_eq!(
        opt_out.visible_text(DocumentTextOptions::default()).text,
        string(pdf, "disabled")
    );
    assert_eq!(derived(&opt_out), [] as [LinkId; 0]);
    assert_eq!(opt_out.reconstruct_bytes(), source);
    let damaged = LinkNetwork::parse(
        string(pdf, "malformed"),
        "PDF",
        ParseConfiguration::default(),
    );
    assert!(!damaged.verify_full_match(None).is_clean());
    assert!(damaged.links().any(
        |link| link.metadata().term() == Some("endobj") && link.metadata().flags().is_missing()
    ));
    let filtered = LinkNetwork::parse_document_bytes(
        &bytes(string(pdf, "optionalFilters")),
        "PDF",
        ParseConfiguration::default(),
    )
    .unwrap();
    assert_eq!(
        filtered.visible_text(DocumentTextOptions::default()).text,
        string(pdf, "optionalText")
    );
    assert_eq!(derived(&filtered).len(), 3);
    let object_bytes = bytes(string(pdf, "objectStream"));
    let object_stream =
        LinkNetwork::parse_document_bytes(&object_bytes, "PDF", ParseConfiguration::default())
            .unwrap();
    assert!(object_stream.verify_full_match(None).is_clean());
    assert_eq!(object_stream.reconstruct_bytes(), object_bytes);
    assert_eq!(
        object_stream
            .visible_text(DocumentTextOptions::default())
            .text,
        string(pdf, "objectStreamText")
    );
    let mapped_bytes = bytes(string(pdf, "mappedGlyphs"));
    let mapped_glyphs =
        LinkNetwork::parse_document_bytes(&mapped_bytes, "PDF", ParseConfiguration::default())
            .unwrap();
    assert_eq!(mapped_glyphs.reconstruct_bytes(), mapped_bytes);
    assert_eq!(
        mapped_glyphs
            .visible_text(DocumentTextOptions::default())
            .text,
        string(pdf, "mappedGlyphText")
    );
    let name =
        "pdf_grammar::document_text::pdf_visible_text_decodes_fonts_and_preserves_binary_source";
    record(
        "I195-DOCUMENT-PDF-BINARY",
        "document-text:pdf",
        "pdfBinaryAndRecoveryLinks",
        name,
    );
    record(
        "I195-DOCUMENT-PDF-FILTER",
        "document-text:pdf",
        "pdfFlateProjectionAndOptOut",
        name,
    );
    record(
        "I195-DOCUMENT-PDF-FONTS",
        "document-text:pdf",
        "pdfUnicodeInReadingOrder",
        name,
    );
    record(
        "I195-DOCUMENT-PDF-ADDITIONAL-FILTERS",
        "document-text:pdf",
        "pdfAsciiAndLzwProjection",
        name,
    );
    record(
        "I195-DOCUMENT-TEXT-OFFSETS-PDF",
        "document-text:pdf",
        "documentTextByteOffsets",
        name,
    );
}

#[test]
fn docx_visible_text_links_stored_and_deflated_parts() {
    let fixture = fixture();
    let docx = &fixture["docx"];
    let markup = string(docx, "markup");
    let part_names: Vec<_> = docx["parts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|name| name.as_str().unwrap())
        .collect();
    for (variant, direct) in [
        ("stored", true),
        ("deflated", false),
        ("utf8Bom", true),
        ("utf16", false),
    ] {
        let source = bytes(string(docx, variant));
        let network =
            LinkNetwork::parse_document_bytes(&source, "DOCX", ParseConfiguration::default())
                .unwrap();
        assert_eq!(network.reconstruct_bytes(), source);
        assert!(network.verify_full_match(None).is_clean());
        let parts: Vec<_> = network
            .links()
            .filter(|link| {
                link.metadata().link_type() == Some(LinkType::Semantic)
                    && link.metadata().term() == Some("document part")
            })
            .filter_map(|link| link.metadata().definition())
            .collect();
        assert_eq!(parts, part_names);
        let projection = network.visible_text(DocumentTextOptions::default());
        assert_eq!(projection.text, string(docx, "text"));
        coverage(&projection, source.len(), false);
        let restored = LinkNetwork::from_lino(&network.to_lino()).unwrap();
        assert_eq!(restored.reconstruct_bytes(), source);
        assert_eq!(
            restored.visible_text(DocumentTextOptions::default()),
            projection
        );
        let first = &projection.map[0];
        let origin = first.origin.as_ref().unwrap();
        assert_eq!(origin.name, "word/document.xml");
        assert_eq!(&markup[origin.start..origin.end], "Café ");
        let part_bytes = &source[first.source_start..first.source_end];
        if direct {
            assert_eq!(part_bytes, "Café ".as_bytes());
        } else {
            assert!(part_bytes.len() > origin.end - origin.start);
        }
        if variant == "stored" {
            let central_directory = source
                .windows(4)
                .position(|signature| signature == b"PK\x01\x02")
                .unwrap();
            let formatted = meta_language::parse_docx_package(&source);
            assert_ne!(formatted.blocks, [] as [BlockNode; 0]);
            assert_eq!(
                meta_language::parse_docx_package(&source[..central_directory]),
                formatted
            );
        }
        let mut linked_trees: Vec<_> = network
            .links()
            .filter(|link| {
                link.metadata().link_type() == Some(LinkType::Semantic)
                    && link.metadata().term() == Some("document")
            })
            .flat_map(|link| link.references().iter())
            .filter_map(|id| network.link(*id))
            .filter(|part| part.metadata().term() == Some("document part"))
            .filter_map(|part| part.metadata().definition())
            .collect();
        linked_trees.sort_unstable();
        assert_eq!(
            linked_trees,
            part_names
                .iter()
                .copied()
                .filter(|name| name.starts_with("word/"))
                .collect::<Vec<_>>()
        );
        let latin1: String = source.iter().copied().map(char::from).collect();
        assert_eq!(
            LinkNetwork::parse(&latin1, "DOCX", ParseConfiguration::default())
                .visible_text(DocumentTextOptions::default())
                .text,
            string(docx, "text")
        );
        let invalid = LinkNetwork::parse_document_bytes(
            &source[..source.len() - 1],
            "DOCX",
            ParseConfiguration::default(),
        )
        .unwrap();
        assert!(
            invalid
                .links()
                .any(|link| link.metadata().term() == Some("ERROR")
                    && link.metadata().flags().is_error())
        );
    }
    assert_eq!(
        LinkNetwork::parse(markup, "DOCX", ParseConfiguration::default())
            .visible_text(DocumentTextOptions::default())
            .text,
        string(docx, "markupText")
    );
    let non_binary_markup = "PK\x03\x04🧉";
    assert_eq!(
        LinkNetwork::parse(non_binary_markup, "DOCX", ParseConfiguration::default())
            .reconstruct_text(),
        non_binary_markup
    );
    let relocated = LinkNetwork::parse_document_bytes(
        &bytes(string(docx, "relocated")),
        "DOCX",
        ParseConfiguration::default(),
    )
    .unwrap();
    let projection = relocated.visible_text(DocumentTextOptions::default());
    assert_eq!(projection.text, string(docx, "text"));
    assert_eq!(
        projection.map[0].origin.as_ref().unwrap().name,
        "office/main.xml"
    );
    let relation_targets: Vec<_> = relocated
        .links()
        .filter(|link| link.metadata().term() == Some("document part relationship"))
        .filter_map(|link| relocated.link(link.references()[1]))
        .filter_map(|link| link.metadata().definition())
        .collect();
    assert_eq!(
        relation_targets,
        [
            "office/main.xml",
            "text/top.xml",
            "text/bottom.xml",
            "text/notes.xml"
        ]
    );
    let name = "pdf_grammar::document_text::docx_visible_text_links_stored_and_deflated_parts";
    record(
        "I195-DOCUMENT-OPC-PARTS",
        "document-text:docx",
        "docxStoredAndDeflatedParts",
        name,
    );
    record(
        "I195-DOCUMENT-DOCX-TEXT",
        "document-text:docx",
        "docxWordprocessingText",
        name,
    );
    record(
        "I195-DOCUMENT-OPC-RELATIONSHIPS",
        "document-text:docx",
        "docxProjectPartsThroughRelationships",
        name,
    );
    record(
        "I195-DOCUMENT-TEXT-OFFSETS-DOCX",
        "document-text:docx",
        "documentTextByteOffsets",
        name,
    );
}

#[test]
fn html_and_markdown_visible_text_preserve_source_spellings() {
    let fixture = fixture();
    let visible = &fixture["visible"];
    for (language, source) in [
        ("HTML", string(visible, "html")),
        ("Markdown", string(visible, "markdown")),
    ] {
        let network = LinkNetwork::parse(source, language, ParseConfiguration::default());
        let projection = network.visible_text(DocumentTextOptions {
            replace_nonbreaking_spaces: true,
            ..DocumentTextOptions::default()
        });
        assert_eq!(projection.text, string(visible, "text"));
        coverage(&projection, source.len(), true);
        for (word, spelling) in [
            ("—", "&mdash;"),
            ("ежемесячно", "ежемесячно"),
            (" ", "&nbsp;"),
            (" ", "&#32;"),
        ] {
            let span = projection
                .map
                .iter()
                .find(|span| &source[span.source_start..span.source_end] == spelling)
                .unwrap();
            assert_eq!(&projection.text[span.text_start..span.text_end], word);
        }
        let original = LinkNetwork::parse_document_bytes(
            source.as_bytes(),
            language,
            ParseConfiguration::default(),
        )
        .unwrap();
        let restored = LinkNetwork::from_lino(&original.to_lino()).unwrap();
        assert_eq!(restored.reconstruct_bytes(), source.as_bytes());
        let bullets = restored.visible_text(DocumentTextOptions {
            block_separator: "|",
            list_bullet: "• ",
            ..DocumentTextOptions::default()
        });
        assert_eq!(bullets.text, string(visible, "alternate"));
        coverage(&bullets, source.len(), true);
    }
    let rich = string(visible, "rich");
    let formatted = LinkNetwork::parse(rich, "md", ParseConfiguration::default())
        .visible_text(DocumentTextOptions::default());
    assert_eq!(formatted.text, string(visible, "richText"));
    coverage(&formatted, rich.len(), true);
    let literal = LinkNetwork::parse("a   b &amp;", "md", ParseConfiguration::default());
    assert_eq!(
        literal
            .visible_text(DocumentTextOptions {
                decode_entities: false,
                collapse_whitespace: false,
                ..DocumentTextOptions::default()
            })
            .text,
        "a   b &amp;"
    );
    let name =
        "pdf_grammar::document_text::html_and_markdown_visible_text_preserve_source_spellings";
    record(
        "I195-VISIBLE-TEXT-HTML",
        "document-text:visible",
        "htmlInlineText",
        name,
    );
    record(
        "I195-VISIBLE-TEXT-MARKDOWN",
        "document-text:visible",
        "markdownVisibleText",
        name,
    );
    record(
        "I195-VISIBLE-TEXT-OFFSETS",
        "document-text:visible",
        "visibleTextByteRanges",
        name,
    );
}

#[test]
fn normalized_nonbreaking_spaces_keep_literal_byte_ranges() {
    let network = LinkNetwork::parse("<p>a\u{a0}b</p>", "HTML", ParseConfiguration::default());
    for collapse_whitespace in [true, false] {
        let projection = network.visible_text(DocumentTextOptions {
            collapse_whitespace,
            replace_nonbreaking_spaces: true,
            ..DocumentTextOptions::default()
        });
        assert_eq!(projection.text, "a b");
        let ranges: Vec<_> = projection
            .map
            .iter()
            .map(|span| (span.source_start, span.source_end))
            .collect();
        assert_eq!(ranges, [(3, 4), (4, 6), (6, 7)]);
    }
}

#[test]
fn html_decodes_named_table_and_split_numeric_references() {
    let fixture = fixture();
    let mut count = 0;
    for group in fixture["references"].as_array().unwrap() {
        let source = string(group, "source");
        let projection = LinkNetwork::parse(source, "HTML", ParseConfiguration::default())
            .visible_text(DocumentTextOptions {
                collapse_whitespace: false,
                ..DocumentTextOptions::default()
            });
        assert_eq!(projection.text, string(group, "text"));
        coverage(&projection, source.len(), true);
        let names = projection
            .map
            .iter()
            .map(|span| &source[span.source_start..span.source_end])
            .filter(|&name| name != "|");
        assert!(names.eq(source.split('|')));
        count += source.split('|').count();
    }
    assert_eq!(count, 2231);
    let source = "&frac12;&#000000000000065;&#x00001F680;&#0;&#xD800;&#1114112;";
    let network = LinkNetwork::parse(source, "HTML", ParseConfiguration::default());
    let projection = network.visible_text(DocumentTextOptions::default());
    assert_eq!(projection.text, "½A🚀���");
    let spellings = projection
        .map
        .iter()
        .map(|span| &source[span.source_start..span.source_end]);
    assert!(spellings.eq(source.split_inclusive(';')));
    assert_eq!(
        network
            .visible_text(DocumentTextOptions {
                decode_entities: false,
                ..DocumentTextOptions::default()
            })
            .text,
        source
    );
    let separated = LinkNetwork::parse(
        "&frac<!-- gap -->12;",
        "HTML",
        ParseConfiguration::default(),
    );
    assert_eq!(
        separated.visible_text(DocumentTextOptions::default()).text,
        "&frac12;"
    );
    record(
        "I195-VISIBLE-TEXT-REFERENCES",
        "document-text:references",
        "htmlCharacterReferences",
        "pdf_grammar::document_text::html_decodes_named_table_and_split_numeric_references",
    );
}

#[test]
fn list_bullets_stay_with_text_and_each_break_keeps_its_anchor() {
    let source = "<ul><li> First</li><li><p>Second</p></li></ul>a<br><br>b";
    let projection = LinkNetwork::parse(source, "HTML", ParseConfiguration::default())
        .visible_text(DocumentTextOptions {
            list_bullet: "• ",
            ..DocumentTextOptions::default()
        });
    assert_eq!(projection.text, "• First\n• Second\na\n\nb");
    coverage(&projection, source.len(), true);
    for span in projection.map.iter().rev().skip(1).take(2) {
        assert_eq!(&source[span.source_start..span.source_end], "<br>");
    }
}

#[test]
fn markdown_omits_heading_and_quote_markers_only_in_context() {
    let source = "# Café ###\n\n> first\n> second\n\nC# > C ###";
    let network = LinkNetwork::parse(source, "Markdown", ParseConfiguration::default());
    assert_eq!(
        network.visible_text(DocumentTextOptions::default()).text,
        "Café\nfirst second\nC# > C ###"
    );
    let projection = network.visible_text(DocumentTextOptions {
        collapse_whitespace: false,
        ..DocumentTextOptions::default()
    });
    assert_eq!(projection.text, "Café\nfirst\nsecond\nC# > C ###");
    coverage(&projection, source.len(), true);
}

fn pdf_stream(number: usize, resources: &str, content: &str) -> String {
    let length = content.len();
    format!(
        "{number} 0 obj\n<< /Length {length} {resources} >>\nstream\n{content}\nendstream\nendobj\n"
    )
}

#[test]
fn pdf_restores_saved_font_after_changing_encodings() {
    let resources = "/Resources << /Font << /A << /Encoding << /Differences [65 /B] >> >> /B << /Encoding << /Differences [65 /C] >> >> >> >>";
    let content = "BT /A 12 Tf ET q BT /B 12 Tf (A) Tj ET Q BT (A) Tj ET";
    let source = format!("%PDF-1.7\n{}%%EOF\n", pdf_stream(1, resources, content));
    let network = LinkNetwork::parse(&source, "PDF", ParseConfiguration::default());
    assert_eq!(
        network.visible_text(DocumentTextOptions::default()).text,
        "C\nB"
    );
}

#[test]
fn pdf_counts_repeated_form_visits_and_discards_incomplete_text() {
    let project = |count| {
        let resources = "/Resources << /XObject << /F 2 0 R >> >>";
        let page = format!("BT (start) Tj ET {}", "/F Do ".repeat(count));
        let form = "/Type /XObject /Subtype /Form /Resources << /XObject << /G 3 0 R >> >>";
        let source = format!(
            "%PDF-1.7\n4 0 obj << /Type /Catalog /Pages 5 0 R >> endobj\n\
             5 0 obj << /Type /Pages /Kids [6 0 R] /Count 1 >> endobj\n\
             6 0 obj << /Type /Page /Parent 5 0 R /Contents 1 0 R {resources} >> endobj\n\
             {}{}{}%%EOF\n",
            pdf_stream(1, "", &page),
            pdf_stream(2, form, &"/G Do ".repeat(count)),
            pdf_stream(3, "/Type /XObject /Subtype /Form", "BT (end) Tj ET")
        );
        LinkNetwork::parse(&source, "PDF", ParseConfiguration::default())
            .visible_text(DocumentTextOptions::default())
            .text
    };
    assert_eq!(project(2), "start\nend\nend\nend\nend");
    assert_eq!(project(100), "");
}

#[test]
fn wordprocessing_markup_skips_hidden_runs_including_tabs_and_breaks() {
    let source = concat!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>"#,
        "<w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t><w:tab/><w:br/></w:r>",
        r#"<w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t>shown</w:t></w:r>"#,
        "<w:r><w:t>!</w:t></w:r></w:p></w:body></w:document>"
    );
    let network = LinkNetwork::parse(source, "DOCX", ParseConfiguration::default());
    assert_eq!(
        network.visible_text(DocumentTextOptions::default()).text,
        "shown!"
    );
}
