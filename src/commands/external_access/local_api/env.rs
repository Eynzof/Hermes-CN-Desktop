//! Edit only literal API assignments. Keep the original byte ranges for
//! everything else, including BOM, quoted multiline values and comments.
//! In particular, never expand $VARIABLE from the desktop process into a key.
use super::{AppError, AppResult, Config, DEFAULT_PORT, HOST};
use std::ops::Range;

const ENABLED: &str = "API_SERVER_ENABLED";
const PORT: &str = "API_SERVER_PORT";
const KEY: &str = "API_SERVER_KEY";
const BIND: &str = "API_SERVER_HOST";

pub(super) struct Document<'a> {
    pub(super) config: Config,
    text: &'a str,
    fields: Vec<(&'a str, Range<usize>)>,
}

fn malformed() -> AppError {
    // Never include the offending line: it might be a secret.
    AppError::FileError("无法安全解析档案的 .env，请检查编码和引号。".into())
}

fn first_line(text: &str) -> &str {
    text.split_once('\n').map_or(text, |(line, _)| line)
}

// Return the literal value and the length to replace, including its quotes.
fn value_span(rest: &str) -> AppResult<(&str, usize)> {
    if let Some(quote @ ('\'' | '"')) = rest.chars().next() {
        let mut escaped = false;
        for (i, c) in rest.char_indices().skip(1) {
            if !escaped && c == quote {
                let tail = first_line(&rest[i + 1..]).trim();
                if !tail.is_empty() && !tail.starts_with('#') {
                    return Err(malformed());
                }
                return Ok((&rest[1..i], i + 1));
            }
            escaped = !escaped && c == '\\';
        }
        return Err(malformed());
    }
    let line = first_line(rest);
    let end = line
        .char_indices()
        .find(|(i, c)| *c == '#' && (*i == 0 || line[..*i].ends_with([' ', '\t'])))
        .map_or(line.len(), |(i, _)| i);
    let value = line[..end].trim_end();
    Ok((value, value.len()))
}

pub(super) fn parse(bytes: &[u8]) -> AppResult<Document<'_>> {
    let text = std::str::from_utf8(bytes).map_err(|_| malformed())?;
    if text.contains('\0') {
        return Err(malformed());
    }
    let mut config = Config {
        enabled: false,
        port: DEFAULT_PORT,
        key: None,
    };
    let mut fields = Vec::new();
    let mut rest = text.strip_prefix('\u{feff}').unwrap_or(text);
    while !rest.is_empty() {
        let line = first_line(rest);
        let next = rest.get(line.len() + 1..).unwrap_or_default();
        let Some((raw_key, _)) = line.split_once('=') else {
            rest = next;
            continue;
        };
        let trimmed = raw_key.trim();
        if trimmed.starts_with('#') {
            rest = next;
            continue;
        }
        let name = trimmed
            .strip_prefix("export")
            .filter(|k| k.starts_with(char::is_whitespace))
            .unwrap_or(trimmed)
            .trim()
            .trim_matches('\'');
        let raw = rest[raw_key.len() + 1..].trim_start_matches([' ', '\t']);
        let (value, len) = value_span(raw)?;
        let offset = text.len() - raw.len();
        let tail = &raw[len..];
        rest = tail.split_once('\n').map_or("", |(_, after)| after);
        match name {
            ENABLED => {
                config.enabled = matches!(
                    value.trim().to_ascii_lowercase().as_str(),
                    "1" | "yes" | "true" | "on"
                )
            }
            PORT => {
                config.port = value
                    .trim()
                    .parse::<u16>()
                    .ok()
                    .filter(|p| *p >= 1024)
                    .unwrap_or(DEFAULT_PORT)
            }
            KEY => config.key = (!value.trim().is_empty()).then(|| value.to_owned()),
            BIND => {}
            _ => continue,
        }
        fields.push((name, offset..offset + len));
    }
    Ok(Document {
        config,
        text,
        fields,
    })
}

impl Document<'_> {
    pub(super) fn update(&self, enabled: bool, port: u16, key: Option<&str>) -> String {
        let port = port.to_string();
        let changes = [
            (ENABLED, Some(if enabled { "true" } else { "false" })),
            (BIND, Some(HOST)),
            (PORT, Some(port.as_str())),
            (KEY, key),
        ];
        let eol = if self.text.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let mut out = String::new();
        let mut pos = 0;
        // Replace every duplicate so readers with first- and last-wins
        // semantics agree. A retained strong key is never re-quoted.
        for (name, span) in &self.fields {
            if let Some((_, Some(value))) = changes.iter().find(|(k, _)| k == name) {
                out.push_str(&self.text[pos..span.start]);
                out.push_str(value);
                pos = span.end;
                if self.text[pos..].starts_with('#') {
                    out.push(' ');
                }
            }
        }
        out.push_str(&self.text[pos..]);
        for (name, value) in changes {
            if let Some(value) = value {
                if self.fields.iter().any(|(k, _)| *k == name) {
                    continue;
                }
                if !out.is_empty() && !out.ends_with('\n') {
                    out.push_str(eol);
                }
                out.push_str(&format!("{name}={value}{eol}"));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_updates_real_assignments_and_keeps_comments() {
        let other =
            "\u{feff}OTHER='a\r\nAPI_SERVER_HOST=part of value\r\nb'\r\n# API_SERVER_KEY=no\r\n";
        let text = format!("{other}export API_SERVER_HOST = 'bad' # save\r\nAPI_SERVER_KEY=# secret\r\nAPI_SERVER_HOST=bad");
        let after = parse(text.as_bytes())
            .unwrap()
            .update(true, 1234, Some("new"));
        assert_eq!(after, format!("{other}export API_SERVER_HOST = 127.0.0.1 # save\r\nAPI_SERVER_KEY=new # secret\r\nAPI_SERVER_HOST=127.0.0.1\r\nAPI_SERVER_ENABLED=true\r\nAPI_SERVER_PORT=1234\r\n"));
        assert!(parse(b"OTHER='unterminated").is_err());
        assert_eq!(
            parse(b"API_SERVER_KEY='hc_#comment' # hi")
                .unwrap()
                .config
                .key
                .as_deref(),
            Some("hc_#comment")
        );
    }
}
