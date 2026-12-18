use base64::{Engine as _, engine::general_purpose::STANDARD};
use nsh_core::prelude::*;
use qrcode::QrCode;
use qrcode::render::svg;
use serde_json::json;

use crate::stellar::FresnicaTx;

/// Pure-Rust QR code generator (`qrcode`) and decoder (`image` + `rqrr`).
#[module]
pub struct FresnicaQr;

#[module]
impl FresnicaQr {
    /// Generates a QR code SVG data URI (`data:image/svg+xml;base64,...`) ready for `<Image>`.
    pub fn generate_svg_data_uri(payload: String, size_px: u32) -> Result<String, String> {
        let trimmed = payload.trim();
        if trimmed.is_empty() {
            return Err("QR payload must not be empty".to_owned());
        }
        let px = size_px.clamp(96, 1024);
        let code = QrCode::new(trimmed.as_bytes()).map_err(|e| format!("qr encode error: {e}"))?;
        let svg_str = code
            .render::<svg::Color>()
            .min_dimensions(px, px)
            .dark_color(svg::Color("#101312"))
            .light_color(svg::Color("#ffffff"))
            .build();
        Ok(format!(
            "data:image/svg+xml;base64,{}",
            STANDARD.encode(svg_str.as_bytes())
        ))
    }

    /// Decodes a base64 JPEG/PNG image and extracts a QR payload (parsing SEP-0007/Stellar address if matched).
    pub fn decode_image_base64(image_b64: String) -> Result<String, String> {
        let raw_b64 = image_b64
            .trim()
            .split_once(',')
            .map(|(_, body)| body)
            .unwrap_or(image_b64.trim());
        let bytes = STANDARD
            .decode(raw_b64)
            .map_err(|e| format!("invalid base64 image: {e}"))?;
        let img = image::load_from_memory(&bytes)
            .map_err(|e| format!("failed to decode image: {e}"))?
            .to_luma8();
        let mut prepared = rqrr::PreparedImage::prepare(img);
        let grids = prepared.detect_grids();
        let grid = grids
            .into_iter()
            .next()
            .ok_or_else(|| "no QR code detected in image".to_owned())?;
        let (_, content) = grid
            .decode()
            .map_err(|e| format!("failed to decode QR grid: {e}"))?;
        let parsed = FresnicaTx::parse_sep7_uri(content.clone())
            .ok()
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok());
        Ok(json!({
            "raw": content,
            "parsed": parsed,
        })
        .to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Luma, ImageBuffer};
    use std::io::Cursor;

    #[test]
    fn generates_svg_and_roundtrips_png_qr_decode() {
        let payload = "web+stellar:pay?destination=GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY&amount=9.5";
        let svg_uri = FresnicaQr::generate_svg_data_uri(payload.to_owned(), 240).unwrap();
        assert!(svg_uri.starts_with("data:image/svg+xml;base64,"));

        // Render a crisp QR code PNG in memory and decode via FresnicaQr::decode_image_base64
        let code = QrCode::new(payload.as_bytes()).unwrap();
        let w = code.width();
        let scale = 6u32;
        let quiet = 4u32;
        let dim = (w as u32 + quiet * 2) * scale;
        let mut img: ImageBuffer<Luma<u8>, Vec<u8>> = ImageBuffer::from_pixel(dim, dim, Luma([255u8]));
        for y in 0..w {
            for x in 0..w {
                let dark = code[(x, y)] == qrcode::Color::Dark;
                if dark {
                    for dy in 0..scale {
                        for dx in 0..scale {
                            img.put_pixel(
                                (x as u32 + quiet) * scale + dx,
                                (y as u32 + quiet) * scale + dy,
                                Luma([0u8]),
                            );
                        }
                    }
                }
            }
        }
        let mut png_bytes = Vec::new();
        img.write_to(&mut Cursor::new(&mut png_bytes), ImageFormat::Png)
            .unwrap();
        let decoded: serde_json::Value = serde_json::from_str(
            &FresnicaQr::decode_image_base64(STANDARD.encode(&png_bytes)).unwrap(),
        )
        .unwrap();
        assert_eq!(decoded["raw"], payload);
        assert_eq!(decoded["parsed"]["amount"], "9.5");
    }
}
