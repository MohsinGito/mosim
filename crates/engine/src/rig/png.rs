//! PNG read and write for the rig builder (doc 19, engine split): any PNG to straight 8-bit RGBA, and
//! straight RGBA back to an 8-bit PNG. Replaces the builder's use of `runtime/src/core/rig/png.ts`.

use std::io::Cursor;
use std::path::Path;

use crate::error::{Error, Result};

/// A straight-alpha RGBA picture, rows top to bottom.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bitmap {
    pub width: u32,
    pub height: u32,
    /// `width * height * 4` bytes.
    pub data: Vec<u8>,
}

impl Bitmap {
    /// A clear picture.
    #[must_use]
    pub fn blank(width: u32, height: u32) -> Self {
        Self {
            width,
            height,
            data: vec![0; width as usize * height as usize * 4],
        }
    }

    /// Alpha at pixel `i` (row-major).
    #[must_use]
    pub fn alpha(&self, i: usize) -> u8 {
        self.data.get(i * 4 + 3).copied().unwrap_or(0)
    }

    /// Pixel count.
    #[must_use]
    pub fn len(&self) -> usize {
        self.width as usize * self.height as usize
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Decodes a PNG of any colour type and depth (16-bit keeps the high byte; transparency keys
/// become alpha) to straight RGBA.
pub fn decode(bytes: &[u8]) -> Result<Bitmap> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .map_err(|e| Error::Invalid(format!("not a readable PNG: {e}")))?;
    let size = reader
        .output_buffer_size()
        .ok_or_else(|| Error::Invalid("PNG too large".into()))?;
    let mut buf = vec![0; size];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|e| Error::Invalid(format!("not a readable PNG: {e}")))?;
    let (width, height) = (info.width, info.height);
    let pixels = width as usize * height as usize;
    let src = &buf[..info.buffer_size()];
    let mut data = Vec::with_capacity(pixels * 4);
    match info.color_type {
        png::ColorType::Rgba => data.extend_from_slice(src),
        png::ColorType::Rgb => {
            for p in src.chunks_exact(3) {
                data.extend_from_slice(&[p[0], p[1], p[2], 255]);
            }
        }
        png::ColorType::GrayscaleAlpha => {
            for p in src.chunks_exact(2) {
                data.extend_from_slice(&[p[0], p[0], p[0], p[1]]);
            }
        }
        png::ColorType::Grayscale => {
            for &g in src {
                data.extend_from_slice(&[g, g, g, 255]);
            }
        }
        png::ColorType::Indexed => {
            return Err(Error::Invalid("PNG palette was not expanded".into()));
        }
    }
    if data.len() != pixels * 4 {
        return Err(Error::Invalid("PNG pixel data is short".into()));
    }
    Ok(Bitmap {
        width,
        height,
        data,
    })
}

/// Encodes straight RGBA as an 8-bit PNG.
pub fn encode(img: &Bitmap) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, img.width, img.height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::High);
        let mut writer = encoder
            .write_header()
            .map_err(|e| Error::Invalid(format!("can't write PNG: {e}")))?;
        writer
            .write_image_data(&img.data)
            .map_err(|e| Error::Invalid(format!("can't write PNG: {e}")))?;
    }
    Ok(out)
}

/// Reads a PNG file.
pub fn read(path: &Path) -> Result<Bitmap> {
    let bytes = std::fs::read(path).map_err(|e| mosim_project::Error::io(path, e))?;
    decode(&bytes).map_err(|e| Error::Invalid(format!("{}: {e}", path.display())))
}

/// Writes a PNG file (folders are made); returns its size in bytes.
pub fn write(path: &Path, img: &Bitmap) -> Result<u64> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| mosim_project::Error::io(dir, e))?;
    }
    let bytes = encode(img)?;
    std::fs::write(path, &bytes).map_err(|e| mosim_project::Error::io(path, e))?;
    Ok(bytes.len() as u64)
}

/// FNV-1a over the pixels, for comparing pictures by value (parity checks).
#[must_use]
pub fn pixel_hash(img: &Bitmap) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for &b in &img.data {
        h ^= u32::from(b);
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_rgba() {
        let mut img = Bitmap::blank(3, 2);
        for (i, b) in img.data.iter_mut().enumerate() {
            *b = u8::try_from(i * 11 % 256).unwrap_or(0);
        }
        let back = decode(&encode(&img).unwrap()).unwrap();
        assert_eq!(back, img);
        assert_eq!(pixel_hash(&back), pixel_hash(&img));
    }
}
