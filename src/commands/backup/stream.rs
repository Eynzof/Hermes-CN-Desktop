//! Bound the decompressed input independently of ZIP metadata. Only a source
//! read failure is recoverable on export. A write failure invalidates the ZIP.
use std::io::{self, Read, Write};

use sha2::{Digest, Sha256};

use super::{check_payload_size, AppError, MAX_BACKUP_TOTAL_BYTES};

pub(super) const BUFFER_BYTES: usize = 256 * 1024;

#[derive(Debug)]
pub(super) enum CopyError {
    Read(io::Error),
    Write(io::Error),
    Limit(AppError),
}

impl From<CopyError> for AppError {
    fn from(value: CopyError) -> Self {
        match value {
            CopyError::Read(err) | CopyError::Write(err) => err.into(),
            CopyError::Limit(err) => err,
        }
    }
}

pub(super) fn copy_hashed(
    input: impl Read,
    mut output: impl Write,
    buffer: &mut [u8],
    remaining: u64,
) -> Result<(u64, String), CopyError> {
    // Read at most one extra byte. Never write that byte to staging.
    let mut input = input.take(remaining + 1);
    let mut digest = Sha256::new();
    let mut bytes = 0;
    loop {
        let n = match input.read(buffer) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(CopyError::Read(e)),
        };
        bytes += n as u64;
        check_payload_size(MAX_BACKUP_TOTAL_BYTES - remaining + bytes).map_err(CopyError::Limit)?;
        output.write_all(&buffer[..n]).map_err(CopyError::Write)?;
        digest.update(&buffer[..n]);
    }
    Ok((bytes, format!("{:x}", digest.finalize())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decompression_stops_before_writing_the_extra_byte() {
        let mut archive = zip::ZipWriter::new(io::Cursor::new(Vec::new()));
        archive
            .start_file(
                "profile/file",
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Deflated),
            )
            .unwrap();
        archive.write_all(&[0; 8192]).unwrap();
        let mut archive = zip::ZipArchive::new(archive.finish().unwrap()).unwrap();
        let mut entry = archive.by_index(0).unwrap();
        let mut output = Vec::new();
        let err = copy_hashed(&mut entry, &mut output, &mut [0; 64], 128).unwrap_err();
        assert!(matches!(err, CopyError::Limit(_)));
        assert_eq!(output.len(), 128);
    }

    #[test]
    fn extraction_stops_at_budget_plus_one_even_if_header_understates_size() {
        let mut source = io::Cursor::new([0u8; 256]);
        let mut target = Vec::new();
        let err = copy_hashed(&mut source, &mut target, &mut [0; 8], 16).unwrap_err();
        assert!(matches!(err, CopyError::Limit(_)));
        assert_eq!(source.position(), 17);
        assert_eq!(target.len(), 16);
    }
}
