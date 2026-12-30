//! Bounded workspace CSV/TSV preview.
use crate::error::{AppError, AppResult};
use crate::preview_sandbox::workspace::{private_dirs, resolve_within_root_strict, WorkspaceRoot};
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    io::Read,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabularInput {
    pub root_path: String,
    pub rel_path: String,
    pub max_rows: Option<usize>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabularPreview {
    encoding: String,
    delimiter: String,
    headers: Vec<String>,
    rows: Vec<Vec<String>>,
    total_rows: usize,
    truncated: bool,
    column_count: usize,
}

const MAX_FILE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_ROWS: usize = 5000;
const MAX_COLUMNS: usize = 1024;
const MAX_CELLS: usize = 100_000;
const MAX_CELL_BYTES: usize = 16 * 1024;
const MAX_TEXT_BYTES: usize = 4 * 1024 * 1024;

#[tauri::command]
pub async fn read_tabular_preview(
    state: tauri::State<'_, crate::state::AppState>,
    input: TabularInput,
) -> AppResult<TabularPreview> {
    // Parsing and character detection are CPU-bound. Bound concurrent buffers
    // too, including when a caller leaves the tab before parsing finishes.
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let slot = SLOTS.acquire().await.map_err(|_| AppError::NotReady)?;
    let private = private_dirs(&state, "表格预览")?;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        read_table(&input, &private)
    })
    .await
    .map_err(|_| AppError::Internal("表格预览中断".into()))?
}

fn read_table(input: &TabularInput, private: &[PathBuf]) -> AppResult<TabularPreview> {
    let root = WorkspaceRoot::checked(Path::new(&input.root_path), private)?;
    let file = resolve_within_root_strict(&root, &input.rel_path)?;
    let too_large = || AppError::InvalidRequest("表格预览限 32 MiB 以内的文件".into());
    let size = file.metadata()?.len();
    if size > MAX_FILE_BYTES {
        return Err(too_large());
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(too_large());
    }
    let (encoding, text) = decode(&bytes)?;
    let tsv = Path::new(&input.rel_path)
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("tsv"));
    let delim = sniff_delimiter(text.as_bytes(), tsv);
    let limit = input.max_rows.unwrap_or(MAX_ROWS).min(MAX_ROWS);
    parse_records(&text, encoding, delim, limit)
}

// BOM-less UTF-16 can also be valid UTF-8 with embedded NULs. Look for
// aligned, zero-extended CSV punctuation in one byte order only.
fn unmarked_utf16(bytes: &[u8]) -> Option<&'static encoding_rs::Encoding> {
    if !bytes.len().is_multiple_of(2) {
        return None;
    }
    let punctuation = b",\t;|\n\r";
    let (mut le, mut be) = (0, 0);
    for pair in bytes.as_chunks::<2>().0.iter().take(4096) {
        le += usize::from(pair[1] == 0 && punctuation.contains(&pair[0]));
        be += usize::from(pair[0] == 0 && punctuation.contains(&pair[1]));
    }
    match (le, be) {
        (2.., 0) => Some(encoding_rs::UTF_16LE),
        (0, 2..) => Some(encoding_rs::UTF_16BE),
        _ => None,
    }
}

fn decode(bytes: &[u8]) -> AppResult<(&'static str, Cow<'_, str>)> {
    use chardetng::{EncodingDetector, Iso2022JpDetection, Utf8Detection};
    use encoding_rs::{Encoding, GB18030, GBK, SHIFT_JIS, UTF_8};

    let (encoding, skip) = if let Some(bom) = Encoding::for_bom(bytes) {
        bom
    } else if let Some(utf16) = unmarked_utf16(bytes) {
        (utf16, 0)
    } else if let Ok(text) = std::str::from_utf8(bytes) {
        if text.contains('\0') {
            return Err(AppError::InvalidRequest("表格中包含二进制内容".into()));
        }
        return Ok((UTF_8.name(), Cow::Borrowed(text)));
    } else {
        let mut detector = EncodingDetector::new(Iso2022JpDetection::Deny);
        detector.feed(bytes, true);
        // A Chinese locale hint alone also classifies valid Japanese tables
        // as GBK. Keep positive Shift_JIS evidence before breaking short ties.
        let neutral = detector.guess(None, Utf8Detection::Allow);
        // Very short Shift_JIS values with an ASCII header can look like
        // single-byte Western text. Check the Japanese prior only in that
        // ambiguous case, with a Shift_JIS double-byte lead in the input.
        let short_japanese = neutral.is_single_byte()
            && bytes.len() <= 8192
            && bytes.iter().any(|b| (0x81..=0x9f).contains(b))
            && detector.guess(Some(b"jp"), Utf8Detection::Allow) == SHIFT_JIS;
        let guess = if neutral == SHIFT_JIS || short_japanese {
            SHIFT_JIS
        } else {
            detector.guess(Some(b"cn"), Utf8Detection::Allow)
        };
        // The detector reports GBK for the shared repertoire. The GB18030
        // decoder also handles the four-byte extension used by modern exports.
        (if guess == GBK { GB18030 } else { guess }, 0)
    };
    let text = encoding
        .decode_without_bom_handling_and_without_replacement(&bytes[skip..])
        .filter(|text| !text.contains('\0'))
        .ok_or_else(|| AppError::InvalidRequest("无法识别表格文本编码".into()))?;
    let label = if encoding == GB18030 {
        "GB18030"
    } else {
        encoding.name()
    };
    Ok((label, text))
}

fn sniff_delimiter(bytes: &[u8], tsv: bool) -> u8 {
    // Parse a bounded sample with the same quoting rules as the real reader.
    // Prefer the filename's default on a tie, including single-column files.
    let sample = &bytes[..bytes.len().min(64 * 1024)];
    let mut best = if tsv { b'\t' } else { b',' };
    let mut score = 0;
    for candidate in *b",\t;|" {
        let mut reader = csv::ReaderBuilder::new()
            .has_headers(false)
            .delimiter(candidate)
            .from_reader(sample);
        if let Some(Ok(header)) = reader.byte_records().next() {
            if header.len() > score || (header.len() == score && tsv && candidate == b'\t') {
                best = candidate;
                score = header.len();
            }
        }
    }
    best
}

fn parse_records(text: &str, encoding: &str, delim: u8, limit: usize) -> AppResult<TabularPreview> {
    // csv indexes every field in a record before returning it. Prevent a line
    // of millions of separators from amplifying the 32 MiB input into offsets.
    if text
        .as_bytes()
        .split(|b| matches!(b, b'\r' | b'\n'))
        .any(|line| {
            line.len() >= MAX_CELLS
                && line
                    .iter()
                    .filter(|&&b| b == delim)
                    .nth(MAX_CELLS - 1)
                    .is_some()
        })
    {
        return Err(AppError::InvalidRequest("表格单行字段过多".into()));
    }
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(delim)
        .from_reader(text.as_bytes());
    let mut record = csv::StringRecord::new();
    let mut columns = 0;
    let mut count = 0usize;
    let mut records = Vec::new();
    let mut remaining = MAX_TEXT_BYTES;
    let mut truncated = false;
    while reader
        .read_record(&mut record)
        .map_err(|_| AppError::InvalidRequest("无法解析表格".into()))?
    {
        count += 1;
        columns = columns.max(record.len().clamp(1, MAX_COLUMNS));
        truncated |= record.len() > MAX_COLUMNS;
        // Keep counting CSV records (including quoted newlines) after the
        // preview is full. A later wider row can reduce the padded row budget.
        let capacity = (limit + 1).min(MAX_CELLS / columns);
        if records.len() >= capacity || remaining == 0 {
            records.truncate(capacity);
            continue;
        }
        let row = record
            .iter()
            .take(columns)
            .map(|field| {
                let end = field.floor_char_boundary(remaining.min(MAX_CELL_BYTES));
                truncated |= end < field.len();
                remaining -= end;
                field[..end].to_owned()
            })
            .collect::<Vec<_>>();
        records.push(row);
    }
    for row in &mut records {
        row.resize(columns, String::new());
    }
    let total_rows = count.saturating_sub(1);
    let mut records = records.into_iter();
    let mut headers = records.next().unwrap_or_default();
    for (index, label) in headers.iter_mut().enumerate() {
        if label.trim().is_empty() {
            *label = format!("列 {}", index + 1);
        }
    }
    truncated |= records.len() < total_rows;
    Ok(TabularPreview {
        encoding: encoding.to_owned(),
        delimiter: char::from(delim).to_string(),
        headers,
        rows: records.collect(),
        total_rows,
        truncated,
        column_count: columns,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use std::fs;

    fn preview(name: &str, bytes: &[u8], max_rows: Option<usize>) -> TabularPreview {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(name), bytes).unwrap();
        read_table(
            &TabularInput {
                root_path: dir.path().to_str().unwrap().into(),
                rel_path: name.into(),
                max_rows,
            },
            &[],
        )
        .unwrap()
    }

    #[test]
    fn decodes_chinese_and_japanese_legacy_tables() {
        for (encoding, name, fields) in [
            (encoding_rs::GB18030, "GB18030", "中文测试𠀀"),
            (encoding_rs::GBK, "GB18030", "张三"),
            (encoding_rs::SHIFT_JIS, "Shift_JIS", "東京都のこんにちは"),
        ] {
            let text = format!("姓名,名称\r\n{fields},123\r\n");
            let (data, _, errors) = encoding.encode(&text);
            assert!(!errors);
            let result = preview("test.csv", &data, None);
            assert_eq!(result.encoding, name);
            assert_eq!(result.headers, ["姓名", "名称"]);
            assert_eq!(result.rows[0][0], fields);
        }
    }

    #[test]
    fn short_east_asian_values_with_ascii_headers() {
        for (encoding, value) in [
            (encoding_rs::GBK, "张三"),
            (encoding_rs::GBK, "王"),
            (encoding_rs::SHIFT_JIS, "日本語"),
        ] {
            let text = format!("a,b\n{value},1\n");
            let (bytes, _, _) = encoding.encode(&text);
            assert_eq!(preview("a.csv", &bytes, None).rows[0][0], value);
        }
    }

    #[test]
    fn detects_boms_and_delimiters_and_counts_records_after_truncation() {
        for (delim, name) in [
            (',', "a.csv"),
            ('\t', "a.tsv"),
            (';', "a.csv"),
            ('|', "a.csv"),
        ] {
            let data = format!(
                "\u{feff}\"a,b,c\"{delim}名\r\n\"x\ny\"\"z\"{delim}李\r\n单列\n末{delim}尾\n"
            );
            let result = preview(name, data.as_bytes(), Some(2));
            assert_eq!(result.encoding, "UTF-8");
            assert_eq!(result.delimiter, delim.to_string());
            assert_eq!(result.headers, ["a,b,c", "名"]);
            assert_eq!(result.column_count, 2);
            assert_eq!(result.rows, [["x\ny\"z", "李"], ["单列", ""]]);
            assert_eq!(result.total_rows, 3);
            assert!(result.truncated);
        }
        for little in [true, false] {
            let bytes: Vec<_> = "\u{feff}用户\t数值\n测试\t2"
                .encode_utf16()
                .flat_map(|v| {
                    if little {
                        v.to_le_bytes()
                    } else {
                        v.to_be_bytes()
                    }
                })
                .collect();
            let result = preview("u.csv", &bytes, None);
            assert_eq!(
                result.encoding,
                if little { "UTF-16LE" } else { "UTF-16BE" }
            );
            assert_eq!(result.rows, [["测试", "2"]]);
            assert!(!result.truncated);
            assert_eq!(preview("u.csv", &bytes[2..], None).rows, result.rows);
        }
        assert_eq!(preview("a.tsv", b"id\n1", None).delimiter, "\t");
    }

    #[test]
    fn limits_rows_cells_and_utf8_bytes_without_losing_the_count() {
        let many = format!("a\n{}", "1\n".repeat(5010));
        let table = preview("a.csv", many.as_bytes(), Some(usize::MAX));
        assert_eq!(table.rows.len(), 5000);
        assert_eq!(table.total_rows, 5010);
        assert!(table.truncated);
        let wide = format!("{}\n", "x,".repeat(100)).repeat(1200);
        let table = preview("a.csv", wide.as_bytes(), None);
        assert!(table.column_count * (table.rows.len() + 1) <= 100_000);
        assert_eq!(table.total_rows, 1199);
        assert!(table.truncated);
        let long = format!("a\n{}", "文".repeat(70000));
        let table = preview("a.csv", long.as_bytes(), None);
        assert!(table.rows[0][0].len() <= MAX_CELL_BYTES);
        assert!(table.truncated);
    }

    #[test]
    fn no_fallback_to_unverified_files_or_oversized_input() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::NamedTempFile::new().unwrap();
        fs::write(dir.path().join(".env"), "a,b").unwrap();
        fs::File::create(dir.path().join("large.csv"))
            .unwrap()
            .set_len(32 * 1024 * 1024 + 1)
            .unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path(), dir.path().join("link.csv")).unwrap();
        for rel in [
            ".env",
            "large.csv",
            "link.csv",
            "../a.csv",
            "%2e%2e/x.csv",
            outside.path().to_str().unwrap(),
        ] {
            let input = TabularInput {
                root_path: dir.path().to_str().unwrap().into(),
                rel_path: rel.into(),
                max_rows: None,
            };
            assert!(read_table(&input, &[]).is_err(), "{rel}");
        }
    }
}
