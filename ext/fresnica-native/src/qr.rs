use base64::{Engine as _, engine::general_purpose::STANDARD};
use nsh_core::prelude::*;
use qrcode::QrCode;
use qrcode::render::svg;
use serde_json::json;

use crate::sep7::parse_sep7_uri;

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
        // A single selected image, bounded before base64 allocation/decoder.
        // No payload, path, or parser diagnostics may enter an error/log.
        const MAX_BYTES: usize = 12 * 1024 * 1024;
        const MAX_EDGE: u32 = 4096;
        const MAX_PIXELS: u64 = 16_777_216;
        const MAX_BASE64: usize = MAX_BYTES.div_ceil(3) * 4;
        if image_b64.len() > MAX_BASE64 + 64 { return Err("qr-image-too-large".into()); }
        let image_b64=zeroize::Zeroizing::new(image_b64);
        let raw_b64 = image_b64.trim();
        let (raw_b64,declared)=if let Some((header,body))=raw_b64.split_once(','){
            let mime=match header{
                "data:image/png;base64"=>image::ImageFormat::Png,
                "data:image/jpeg;base64"=>image::ImageFormat::Jpeg,
                _=>return Err("qr-image-invalid".into()),
            };
            (body,Some(mime))
        } else {(raw_b64,None)};
        if raw_b64.is_empty()||raw_b64.len()>MAX_BASE64{return Err("qr-image-too-large".into());}
        let bytes=zeroize::Zeroizing::new(STANDARD.decode(raw_b64).map_err(|_|"qr-image-invalid")?);
        if bytes.is_empty()||bytes.len()>MAX_BYTES{return Err("qr-image-too-large".into());}
        let format=match image::guess_format(&bytes).map_err(|_|"qr-image-invalid")?{
            v @ (image::ImageFormat::Jpeg|image::ImageFormat::Png)=>v,
            _=>return Err("qr-image-invalid".into()),
        };
        if declared.is_some_and(|d|d!=format){return Err("qr-image-invalid".into())}
        let reader=image::ImageReader::with_format(std::io::Cursor::new(&*bytes),format);
        let (width,height)=reader.into_dimensions().map_err(|_|"qr-image-invalid")?;
        if width==0||height==0||width>MAX_EDGE||height>MAX_EDGE||u64::from(width)*u64::from(height)>MAX_PIXELS{
            return Err("qr-image-too-large".into())
        }
        let mut reader=image::ImageReader::with_format(std::io::Cursor::new(&*bytes),format);
        let mut limits=image::Limits::default();limits.max_image_width=Some(MAX_EDGE);limits.max_image_height=Some(MAX_EDGE);limits.max_alloc=Some(96*1024*1024);reader.limits(limits);
        let img=reader.decode().map_err(|_|"qr-image-invalid")?.to_luma8();
        let mut prepared=rqrr::PreparedImage::prepare(img);
        let grids=prepared.detect_grids();
        if grids.is_empty(){return Err("qr-image-empty".into())}
        if grids.len()>16{return Err("qr-image-ambiguous".into())}
        let mut content:Option<String>=None;
        for grid in grids{
            let (_,next)=grid.decode().map_err(|_|"qr-image-invalid")?;
            if next.trim().is_empty()||next.len()>4096{return Err("qr-image-invalid".into())}
            if content.as_ref().is_some_and(|v|v!=&next){return Err("qr-image-ambiguous".into())}
            content=Some(next);
        }
        let content=content.ok_or("qr-image-empty")?;
        let parsed = parse_sep7_uri(&content).ok();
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

    fn two_codes(left:&str,right:&str)->String{
        let scale=6u32;
        let mut output:ImageBuffer<Luma<u8>,Vec<u8>>=ImageBuffer::from_pixel(480,240,Luma([255]));
        for (side,text) in [left,right].into_iter().enumerate(){
            let code=QrCode::new(text.as_bytes()).unwrap();let width=code.width();
            for y in 0..width{for x in 0..width{
                if code[(x,y)]==qrcode::Color::Dark{
                    for dy in 0..scale{for dx in 0..scale{
                        output.put_pixel(side as u32*240+24+x as u32*scale+dx,24+y as u32*scale+dy,Luma([0]));
                    }}
                }
            }}
        }
        let mut png=Vec::new();output.write_to(&mut Cursor::new(&mut png),ImageFormat::Png).unwrap();STANDARD.encode(png)
    }

    #[test]
    fn multiple_distinct_qr_are_rejected_and_identical_duplicates_are_allowed(){
        assert_eq!(FresnicaQr::decode_image_base64(two_codes("one","two")).unwrap_err(),"qr-image-ambiguous");
        let identical:serde_json::Value=serde_json::from_str(&FresnicaQr::decode_image_base64(two_codes("same","same")).unwrap()).unwrap();
        assert_eq!(identical["raw"],"same");
        let mut png=Vec::new();ImageBuffer::<Luma<u8>,Vec<u8>>::from_pixel(200,200,Luma([255]))
            .write_to(&mut Cursor::new(&mut png),ImageFormat::Png).unwrap();
        assert_eq!(FresnicaQr::decode_image_base64(STANDARD.encode(png)).unwrap_err(),"qr-image-empty");
        assert_eq!(FresnicaQr::decode_image_base64("data:text/html;base64,AAAA".into()).unwrap_err(),"qr-image-invalid");
    }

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
