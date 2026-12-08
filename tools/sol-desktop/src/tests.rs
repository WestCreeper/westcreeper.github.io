use crate::sol::{Kind, Sol, Value};

pub fn fixture(version: u8, body: &[u8]) -> Vec<u8> {
    let mut bytes = b"\0\xbf\0\0\0\0TCSO\0\x04\0\0\0\0\0\x04test\0\0\0".to_vec();
    bytes.push(version);
    bytes.extend(body);
    let size = (bytes.len() - 6) as u32;
    bytes[2..6].copy_from_slice(&size.to_be_bytes());
    bytes
}

#[test]
fn amf0_keeps_source_trailer_and_supports_nested_path_changes() {
    let trailer = b"\0\xff\0\0\0\x04\0\x02/a";
    let mut body = b"\0\x01a\x01\0\0".to_vec();
    body.extend(trailer);
    let source = Sol::parse(fixture(0, &body)).unwrap();
    let modified = source
        .change(source.roots[0], Kind::Boolean, "true")
        .unwrap()
        .unwrap();
    assert!(modified.bytes.ends_with(trailer));
    let path = "progress.items[0][\"存档.名称\"]";
    let added = modified
        .add(None, path, Kind::String, "小小冒险家")
        .unwrap();
    let entry = added.find(path).unwrap();
    assert_eq!(added.text(entry, 80), "小小冒险家");
    assert!(added.bytes.ends_with(trailer));
    let changed = added.change(entry, Kind::Number, "123.5").unwrap().unwrap();
    assert_eq!(changed.text(changed.find(path).unwrap(), 80), "123.5");
    let array = changed.find("progress.items").unwrap();
    let next = changed
        .add(Some(array), "[1]", Kind::Boolean, "false")
        .unwrap();
    let deleted = next
        .delete(next.find("progress.items[0]").unwrap())
        .unwrap();
    assert_eq!(
        deleted.text(deleted.find("progress.items[0]").unwrap(), 20),
        "false"
    );
    assert!(deleted.find("progress.items[1]").is_none());
}

#[test]
fn amf3_string_aliases_keep_unrelated_values_and_keys() {
    let source = Sol::parse(fixture(3, b"\x03a\x06\x05hi\0\x03b\x06\x02\0")).unwrap();
    let changed = source
        .change(source.find("a").unwrap(), Kind::String, "新值")
        .unwrap()
        .unwrap();
    assert_eq!(changed.text(changed.find("a").unwrap(), 50), "新值");
    assert_eq!(changed.text(changed.find("b").unwrap(), 50), "hi");
    let alias = changed
        .add(None, "[\"键.名\"]", Kind::String, "hi")
        .unwrap();
    let deleted = alias.delete(alias.find("b").unwrap()).unwrap();
    assert_eq!(deleted.text(deleted.find("[\"键.名\"]").unwrap(), 50), "hi");
}

#[test]
fn amf3_structural_edits_reindex_cycles_and_protect_references() {
    let source = Sol::parse(fixture(
        3,
        b"\x03a\x09\x05\x01\x0a\x0b\x01\x01\x0a\x0b\x01\x09self\x0a\x04\x01\0",
    ))
    .unwrap();
    assert!(source.delete(source.find("a[1]").unwrap()).is_ok());
    let shifted = source.delete(source.find("a[0]").unwrap()).unwrap();
    let object = shifted.find("a[0]").unwrap();
    let self_field = shifted.find("a[0].self").unwrap();
    assert!(
        matches!(shifted.fields[self_field].value, Value::Reference { index: 1, target: Some(target) } if object == target)
    );
    let shared = Sol::parse(fixture(3, b"\x03a\x0a\x0b\x01\x01\0\x03b\x0a\0\0")).unwrap();
    assert!(shared.delete(shared.find("a").unwrap()).is_err());
    let without_reference = shared.delete(shared.find("b").unwrap()).unwrap();
    assert!(without_reference
        .delete(without_reference.find("a").unwrap())
        .unwrap()
        .roots
        .is_empty());
}

#[test]
fn vector_values_are_editable_without_changing_the_vector_type() {
    let data = Sol::parse(fixture(3, b"\x03v\x0e\x03\x01\0\0\0\x09\0")).unwrap();
    let item = data.fields[data.roots[0]].children.as_ref().unwrap()[0];
    assert!(!data.fields[item].can_delete());
    assert_eq!(data.available_types(item), [Kind::Integer]);
    assert!(data.change(item, Kind::Integer, "-1").is_err());
    let edited = data
        .change(item, Kind::Integer, "4294967295")
        .unwrap()
        .unwrap();
    assert_eq!(edited.text(item, 80), "4294967295");
}

#[test]
fn parser_rejects_bad_lengths_and_unknown_references() {
    assert!(Sol::parse(vec![0, 191]).is_err());
    assert!(Sol::parse(fixture(3, b"\x03r\x0a\0\0")).is_err());
    assert!(Sol::parse(fixture(0, b"\0\x01x\x0c\xff\xff\xff\xff\0")).is_err());
}

#[test]
fn scan_and_export_keep_source_bytes_and_unicode_paths() {
    let test = std::env::temp_dir().join(format!("wc-sol-test-{}", std::process::id()));
    let nested = test.join("测试存档");
    std::fs::create_dir_all(&nested).unwrap();
    let existing = nested.join("进度.SOL");
    let bytes = fixture(0, b"\0\x01a\x01\0\0");
    std::fs::write(&existing, &bytes).unwrap();
    let scan = crate::disk::scan(vec![test.clone(), test.clone()]);
    assert_eq!(scan.files, [existing.clone()]);
    let data = crate::disk::open(&existing).unwrap();
    let changed = data.change(0, Kind::Boolean, "true").unwrap().unwrap();
    let out = test.join("导出.sol");
    crate::disk::export(&out, &changed.bytes).unwrap();
    assert_eq!(crate::disk::open(&out).unwrap().text(0, 20), "true");
    assert_eq!(std::fs::read(&existing).unwrap(), bytes);
    std::fs::remove_file(out).unwrap();
    std::fs::remove_file(existing).unwrap();
    std::fs::remove_dir(nested).unwrap();
    std::fs::remove_dir(test).unwrap();
}

#[test]
fn matches_web_parser_and_mutations_on_real_saves_when_corpus_is_available() {
    // Generated with the browser parser from real AMF0/3 saves. Paths are kept outside the repository.
    let Some(path) = std::env::var_os("WC_SOL_CORPUS") else {
        return;
    };
    let text = std::fs::read_to_string(path).unwrap();
    let cases: serde_json::Value = serde_json::from_str(&text).unwrap();
    let cases = cases.as_array().unwrap();
    assert!(cases.len() >= 20);
    for case in cases {
        let name = case["file"].as_str().unwrap();
        let raw = std::fs::read(name).unwrap();
        let data = Sol::parse(raw).unwrap_or_else(|err| panic!("{name}: {err}"));
        assert_eq!(
            u64::from(data.version),
            case["version"].as_u64().unwrap(),
            "{name}"
        );
        assert_eq!(
            data.fields.len(),
            case["fields"].as_u64().unwrap() as usize,
            "{name}"
        );
        assert_eq!(
            data.roots.len(),
            case["roots"].as_u64().unwrap() as usize,
            "{name}"
        );
        if let Some(edit) = case.get("edit") {
            let id = edit["id"].as_u64().unwrap() as usize;
            let expected = std::fs::read(edit["expected"].as_str().unwrap()).unwrap();
            let change = data
                .change(id, data.fields[id].kind, edit["input"].as_str().unwrap())
                .unwrap()
                .unwrap();
            assert_eq!(change.bytes, expected, "{name}: field {id}");
        }
    }
    eprintln!(
        "Verified {} AMF0/AMF3 saves against the web version",
        cases.len()
    );
}
