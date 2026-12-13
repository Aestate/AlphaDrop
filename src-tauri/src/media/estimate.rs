use super::*;
use image::GenericImage;

// Sample the resized pixels on JPEG block boundaries. This keeps the work
// per quality bounded while preserving texture that a tiny thumbnail loses.
fn sample_axis(length: u32) -> Vec<(u32, u32)> {
    const TILE: u32 = 48;
    const GRID: u32 = 8;
    if length <= GRID * TILE {
        return vec![(0, length)];
    }
    (0..GRID)
        .map(|i| {
            let center = (2 * i + 1) * length / (2 * GRID);
            ((center - TILE / 2) / 8 * 8, TILE)
        })
        .collect()
}

// The encoder writes length-prefixed segments up to SOS. Metadata and
// tables occur once per file, regardless of the sampled pixel area.
fn header_size(bytes: &[u8]) -> Option<usize> {
    let mut offset = 2;
    loop {
        let segment = bytes.get(offset..offset + 4)?;
        let len = u16::from_be_bytes([segment[2], segment[3]]) as usize;
        if segment[0] != 0xff || len < 2 {
            return None;
        }
        offset += 2 + len;
        if segment[1] == 0xda {
            return (offset <= bytes.len()).then_some(offset);
        }
    }
}

impl ExportImage {
    pub(crate) fn estimate_sizes<const N: usize>(
        mut self,
        qualities: [u8; N],
    ) -> Result<[u64; N], String> {
        let (w, h) = self.pixels.dimensions();
        let xs = sample_axis(w);
        let ys = sample_axis(h);
        let blocks = |n: u32| u64::from(n.div_ceil(8));
        let total = blocks(w) * blocks(h);
        if xs.len() > 1 || ys.len() > 1 {
            let mut sample = image::DynamicImage::new(
                xs.iter().map(|&(_, n)| n).sum(),
                ys.iter().map(|&(_, n)| n).sum(),
                self.pixels.color(),
            );
            for (j, &(y, height)) in ys.iter().enumerate() {
                for (i, &(x, width)) in xs.iter().enumerate() {
                    sample
                        .copy_from(
                            &*self.pixels.view(x, y, width, height),
                            i as u32 * width,
                            j as u32 * height,
                        )
                        .map_err(|e| e.to_string())?;
                }
            }
            self.pixels = sample;
        }
        let sampled = blocks(self.pixels.width()) * blocks(self.pixels.height());
        let mut encoded = Vec::new();
        let mut sizes = [0; N];
        for (index, q) in qualities.into_iter().enumerate() {
            encoded.clear();
            self.write_jpg(&mut encoded, q)?;
            let fixed = header_size(&encoded).ok_or("JPEG header")? as u64 + 2;
            let data = (encoded.len() as u64).saturating_sub(fixed);
            sizes[index] = fixed + data * total / sampled;
        }
        Ok(sizes)
    }
}
