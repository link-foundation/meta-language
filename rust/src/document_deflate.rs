use flate2::{Decompress, FlushDecompress, Status};

pub(crate) const MAXIMUM_PART_BYTES: usize = 16 * 1024 * 1024;
pub(crate) const MAXIMUM_DOCUMENT_BYTES: usize = 64 * 1024 * 1024;

// Allocate in chunks and account for compressed input and decoded output
// separately. The extra byte lets the decoder finish at the exact limit.
pub(crate) fn inflate(input: &[u8], zlib_header: bool, limit: usize) -> Option<Vec<u8>> {
    let mut decoder = Decompress::new(zlib_header);
    let mut output = Vec::new();
    let mut chunk = [0; 8192];
    loop {
        let start = usize::try_from(decoder.total_in()).ok()?;
        let written = output.len();
        let capacity = chunk.len().min(limit.checked_sub(written)? + 1);
        let status = decoder
            .decompress(
                &input[start..],
                &mut chunk[..capacity],
                FlushDecompress::None,
            )
            .ok()?;
        let new_len = usize::try_from(decoder.total_out()).ok()?;
        let produced = new_len.checked_sub(written)?;
        if new_len > limit {
            return None;
        }
        output.extend_from_slice(chunk.get(..produced)?);
        if status == Status::StreamEnd {
            return (usize::try_from(decoder.total_in()).ok()? == input.len()).then_some(output);
        }
        if produced == 0 && usize::try_from(decoder.total_in()).ok()? == start {
            return None;
        }
    }
}
