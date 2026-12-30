//! Core treats a YAML disable as explicit, even when a usable key exists.
//! Keep the key for later re-enabling without inadvertently starting a listener.
use super::{AppError, AppResult};
use serde_yaml::Value;

fn invalid() -> AppError {
    // Parser diagnostics may contain credentials from an adjacent line.
    AppError::FileError("无法安全解析 config.yaml 的 API 服务设置，请检查配置。".into())
}

fn parse(input: &[u8]) -> AppResult<Value> {
    let doc = serde_yaml::from_slice::<Value>(input).map_err(|_| invalid())?;
    for section in [&doc, &doc["platforms"], &doc["platforms"]["api_server"]] {
        if !matches!(section, Value::Null | Value::Mapping(_)) {
            return Err(invalid());
        }
    }
    Ok(doc)
}

pub(super) fn enabled(input: &[u8]) -> AppResult<Option<bool>> {
    let doc = parse(input)?;
    // Core's config_loader merges these blocks, then applies the root
    // shorthand. Only an explicit switch overrides the old .env fallback.
    let sections = [
        &doc["api_server"],
        &doc["gateway"]["api_server"],
        &doc["platforms"]["api_server"],
        &doc["gateway"]["platforms"]["api_server"],
    ];
    let Some(value) = sections.iter().find_map(|s| s.get("enabled")) else {
        return Ok(None);
    };
    Ok(Some(match value {
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_i64() == Some(1),
        Value::String(s) => matches!(
            s.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on" | "y"
        ),
        Value::Null => false,
        _ => return Err(invalid()),
    }))
}

// Core uses YAML 1.1. Re-emitting the whole document with serde_yaml
// (1.2) can turn quoted strings like "off" into booleans. Edit only the
// switch, and accept an edit only if re-parsing gives exactly the requested
// tree. Unrecognized syntax is left untouched.
fn insert_entry(text: &str, start: usize, entry: &str) -> String {
    let mut pos = if start == 0 && text.starts_with('\u{feff}') {
        3
    } else {
        start
    };
    for line in text[pos..].split_inclusive('\n') {
        let trimmed = line.trim_start();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.trim_end() == "---" {
            pos += line.len();
        } else {
            pos += line.len() - trimmed.len();
            break;
        }
    }
    let mut out = text.to_owned();
    if text[pos..].starts_with('{') {
        out.insert_str(pos + 1, &format!("{entry}, "));
    } else {
        let indent = text[..pos]
            .rsplit('\n')
            .next()
            .unwrap_or_default()
            .trim_start_matches('\u{feff}');
        let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
        if pos == text.len() && !indent.trim().is_empty() {
            out.push_str(newline);
            out.push_str(entry);
            out.push_str(newline);
        } else if indent.trim().is_empty() {
            out.insert_str(pos, &format!("{entry}{newline}{indent}"));
        }
    }
    out
}

fn edit(
    text: &str,
    key: Option<&str>,
    replace: bool,
    entry: &str,
    expected: &Value,
) -> AppResult<String> {
    let matches = |s: &str| parse(s.as_bytes()).is_ok_and(|v| &v == expected);
    let Some(key) = key else {
        let out = insert_entry(text, 0, entry);
        return matches(&out).then_some(out).ok_or_else(invalid);
    };
    for (index, _) in text.match_indices(key) {
        let suffix = text[index + key.len()..].trim_start_matches(['"', '\'', ' ', '\t']);
        let Some(raw) = suffix.strip_prefix(':') else {
            continue;
        };
        let raw = raw.trim_start_matches([' ', '\t']);
        let start = text.len() - raw.len();
        let out = if replace {
            let old = raw
                .split(['#', '\r', '\n', ',', '}'])
                .next()
                .unwrap_or_default()
                .trim_end();
            let mut out = text.to_owned();
            let leading = if text[..start].ends_with(':') {
                " "
            } else {
                ""
            };
            let trailing = if raw.starts_with('#') { " " } else { "" };
            out.replace_range(
                start..start + old.len(),
                &format!("{leading}{entry}{trailing}"),
            );
            out
        } else {
            insert_entry(text, start, entry)
        };
        if matches(&out) {
            return Ok(out);
        }
    }
    Err(invalid())
}

// Locate the first missing or null section. Add only its missing subtree,
// using a flow mapping so existing block and inline mappings both work.
fn set_switch(text: &mut String, doc: &mut Value, path: &[&str], enabled: bool) -> AppResult<()> {
    let mut node = &mut *doc;
    for (index, &key) in path.iter().enumerate() {
        if index + 1 < path.len() && node[key].is_mapping() {
            node = &mut node[key];
            continue;
        }
        if node[key].as_bool() == Some(enabled) {
            return Ok(());
        }
        let replace = node.get(key).is_some();
        let mut value = enabled.to_string();
        for child in path[index + 1..].iter().rev() {
            value = format!("{{{child}: {value}}}");
        }
        node[key] = serde_yaml::from_str(&value).map_err(|_| invalid())?;
        let target = if replace {
            Some(key)
        } else {
            value = format!("{key}: {value}");
            path[..index].last().copied()
        };
        *text = edit(text, target, replace, &value, doc)?;
        break;
    }
    Ok(())
}

pub(super) fn update(input: &[u8], enabled: bool) -> AppResult<Vec<u8>> {
    let mut doc = parse(input)?;
    let mut text = std::str::from_utf8(input)
        .map_err(|_| invalid())?
        .to_owned();
    set_switch(
        &mut text,
        &mut doc,
        &["platforms", "api_server", "enabled"],
        enabled,
    )?;
    // These two historical shorthands win over platforms.api_server.
    // Synchronize an existing switch only, leaving all other channels alone.
    if doc["api_server"].get("enabled").is_some() {
        set_switch(&mut text, &mut doc, &["api_server", "enabled"], enabled)?;
    }
    if doc["gateway"]["api_server"].get("enabled").is_some() {
        set_switch(
            &mut text,
            &mut doc,
            &["gateway", "api_server", "enabled"],
            enabled,
        )?;
    }
    Ok(text.into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn core_shorthands_do_not_override_the_new_switch() {
        let yaml = b"platforms: {api_server: {enabled: false}}\napi_server: {enabled: true, extra: {port: 9999}}\ngateway: {api_server: {enabled: true}, other: 1}\n";
        assert_eq!(enabled(yaml).unwrap(), Some(true));
        let off = update(yaml, false).unwrap();
        assert_eq!(enabled(&off).unwrap(), Some(false));
        let on = update(&off, true).unwrap();
        let doc = parse(&on).unwrap();
        for section in [&doc["platforms"], &doc["gateway"], &doc] {
            assert_eq!(section["api_server"]["enabled"].as_bool(), Some(true));
        }
        assert_eq!(doc["api_server"]["extra"]["port"].as_i64(), Some(9999));
        assert_eq!(doc["gateway"]["other"].as_i64(), Some(1));
        assert_eq!(update(&on, true).unwrap(), on);
    }

    #[test]
    fn preserve_other_channels_comments_and_yaml_11_strings() {
        let before = "\u{feff}# user\r\nmodel: 'off'\r\nplatforms:\r\n  telegram: {enabled: false}\r\n  api_server: # local\r\n    enabled: false # switch\r\n    extra: {model_name: 'yes'}\r\n";
        let on = update(before.as_bytes(), true).unwrap();
        assert_eq!(
            String::from_utf8(on).unwrap(),
            before.replace("false # switch", "true # switch")
        );
        for original in [
            "",
            "# blank",
            "{}\n",
            "model: 'off'\n",
            "platforms: {}\n",
            "platforms: # keep\n  telegram: {enabled: true}\n",
            "platforms: {api_server: {extra: {model_name: 'no'}}}",
            "platforms:\n  api_server:\n    extra: {}\n",
            "platforms:\n  api_server: null\n",
        ] {
            let off = update(original.as_bytes(), false).unwrap();
            assert_eq!(enabled(&off).unwrap(), Some(false), "{original}");
            let on = update(&off, true).unwrap();
            assert_eq!(enabled(&on).unwrap(), Some(true));
        }
    }
}
