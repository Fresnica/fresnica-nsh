//! Fixed-origin, opt-in account avatar transport. Mirrors RN dd4227b7
//! NativeSafePublicTransport, PublicAssetDns and PublicAssetValidation.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::{ImageFormat, ImageReader, Limits};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{Cursor, Read},
    net::{IpAddr, SocketAddr, ToSocketAddrs},
    str::FromStr,
    sync::{Arc, LazyLock, Mutex, atomic::{AtomicBool, Ordering}},
    time::Duration,
};
use stellar_xdr::MuxedAccount;
use ureq::{Agent, Error, config::Config, http::Uri, unversioned::{
    resolver::{Resolver, ResolvedSocketAddrs},
    transport::{DefaultConnector, NextTimeout},
}};

const HOST: &str = "horizon.stellarcn.org";
const MAX_BYTES: usize = 262_144;
const MAX_ACTIVE: usize = 2;
const BLOCKED: &str = "asset-download-blocked";
const CANCELLED: &str = "asset-download-cancelled";
const INVALID: &str = "asset-download-invalid";
const TRANSIENT: &str = "asset-download-transient";

fn valid_address(value: &str) -> bool {
    match value.as_bytes().first() {
        Some(b'G') => stellar_strkey::ed25519::PublicKey::from_string(value)
            .is_ok_and(|address| address.to_string() == value),
        Some(b'M') => MuxedAccount::from_str(value)
            .is_ok_and(|address| address.to_string() == value),
        _ => false,
    }
}
fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a,b,c,_] = v4.octets();
            !(a == 0 || a == 10 || a == 127 || a >= 224 ||
              a == 100 && (64..=127).contains(&b) || a == 169 && b == 254 ||
              a == 172 && (16..=31).contains(&b) ||
              a == 192 && (b == 168 || b == 88 && c == 99 || b == 0 && (c == 0 || c == 2)) ||
              a == 198 && (b == 18 || b == 19 || b == 51 && c == 100) ||
              a == 203 && b == 0 && c == 113)
        },
        IpAddr::V6(v6) => {
            let [a,b,c,d,..] = v6.octets();
            // Global unicast only; refuse transition/special/documentation ranges.
            a & 224 == 32 &&
                !(a == 32 && (b == 1 && (c < 2 || c == 13 && d == 184) || b == 2)) &&
                !(a == 63 && b == 255 && c & 240 == 0)
        },
    }
}
pub(crate) fn validate_answers(addresses: impl IntoIterator<Item=SocketAddr>) -> Result<Vec<SocketAddr>, Error> {
    let mut result = Vec::new();
    // Validate every DNS answer, not just the chosen address. Only a bounded
    // set is handed to ureq's connector, which connects those exact IPs.
    for address in addresses {
        if !public_ip(address.ip()) || address.port() != 443 {
            return Err(Error::BadUri(BLOCKED.into()));
        }
        if result.len() < 16 && !result.contains(&address) { result.push(address); }
    }
    if result.is_empty() { return Err(Error::HostNotFound); }
    Ok(result)
}
#[derive(Debug)]
struct PublicResolver { cancelled: Arc<AtomicBool> }
impl Resolver for PublicResolver {
    fn resolve(&self, uri: &Uri, _config: &Config, _timeout: NextTimeout) -> Result<ResolvedSocketAddrs,Error> {
        if self.cancelled.load(Ordering::Acquire) { return Err(Error::BadUri(CANCELLED.into())); }
        if uri.scheme_str() != Some("https") || uri.authority().map(|a| a.as_str()) != Some(HOST) {
            return Err(Error::BadUri(BLOCKED.into()));
        }
        // Use one native resolver lookup, not a preflight lookup plus a second
        // hostname connection. Keep the job's capacity occupied for the full
        // lifetime of the OS resolver (even if cancellation occurs during DNS),
        // instead of spawning detached resolver threads on repeated timeouts.
        let answers = validate_answers((HOST,443).to_socket_addrs()?)?;
        if self.cancelled.load(Ordering::Acquire) { return Err(Error::BadUri(CANCELLED.into())); }
        let mut result = self.empty();
        for address in answers { result.push(address); }
        Ok(result)
    }
}
fn checked_image(bytes: &[u8]) -> Result<&'static str,String> {
    if bytes.is_empty() || bytes.len() > MAX_BYTES { return Err(INVALID.into()); }
    let (format,mime) = match image::guess_format(bytes) {
        Ok(ImageFormat::Png) => (ImageFormat::Png,"image/png"),
        Ok(ImageFormat::Jpeg) => (ImageFormat::Jpeg,"image/jpeg"),
        _ => return Err(INVALID.into()),
    };
    // Original Android accepts at most 512x512 and requires successful decode,
    // not just magic/claimed MIME. Apply strict width and height before decode.
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(512);
    limits.max_image_height = Some(512);
    limits.max_alloc = Some(8 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().map_err(|_|INVALID)?;
    if image.width() == 0 || image.height() == 0 { return Err(INVALID.into()); }
    Ok(mime)
}

struct Request { cancelled: Arc<AtomicBool>, agent: Agent }
impl Request {
    fn new() -> Self {
        let cancelled = Arc::new(AtomicBool::new(false));
        let config = Agent::config_builder()
            .https_only(true).proxy(None).max_redirects(0).max_redirects_will_error(false)
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(30)))
            .timeout_connect(Some(Duration::from_secs(10)))
            .build();
        let agent = Agent::with_parts(config,DefaultConnector::default(),PublicResolver{cancelled:cancelled.clone()});
        Self { cancelled,agent }
    }
    fn stop(&self) {
        self.cancelled.store(true,Ordering::Release);
        self.agent.clone().shutdown();
    }
    fn ensure_active(&self) -> Result<(),String> {
        if self.cancelled.load(Ordering::Acquire) { Err(CANCELLED.into()) } else { Ok(()) }
    }
}
#[derive(Default)]
struct Registry { enabled: bool, jobs: HashMap<String,Arc<Request>> }
static REQUESTS: LazyLock<Mutex<Registry>> = LazyLock::new(||Mutex::new(Registry::default()));
impl Registry {
    fn set_enabled(&mut self, enabled:bool) {
        self.enabled = enabled;
        if !enabled {
            // Leave cancelled jobs registered until their worker exits, so a
            // stalled resolver or image decoder cannot make request count unbounded.
            for request in self.jobs.values() { request.stop(); }
        }
    }
    fn register(&mut self, id:&str, address:&str) -> Result<Arc<Request>,String> {
        if !self.enabled { return Err(BLOCKED.into()); }
        if !valid_address(address) || id.is_empty() || id.len()>128 ||
            !id.bytes().all(|b|b.is_ascii_alphanumeric()||b == b'-'||b == b'_') {
            return Err(INVALID.into());
        }
        if self.jobs.len() >= MAX_ACTIVE || self.jobs.contains_key(id) { return Err(TRANSIENT.into()); }
        let request = Arc::new(Request::new());
        self.jobs.insert(id.into(),request.clone());
        Ok(request)
    }
}
pub fn set_enabled(enabled: bool) -> Result<(),String> {
    REQUESTS.lock().map_err(|_|TRANSIENT)?.set_enabled(enabled);
    Ok(())
}
pub fn cancel(request_id:&str) -> Result<(),String> {
    if let Some(request) = REQUESTS.lock().map_err(|_|TRANSIENT)?.jobs.get(request_id) {
        request.stop();
    }
    Ok(())
}
pub struct Job { request_id:String, address:String, request:Arc<Request> }
pub fn begin(request_id:&str,address:&str) -> Result<Job,String> {
    let request = REQUESTS.lock().map_err(|_|TRANSIENT)?.register(request_id,address)?;
    Ok(Job{request_id:request_id.into(),address:address.into(),request})
}
impl Drop for Job {
    fn drop(&mut self) {
        self.request.stop();
        if let Ok(mut registry) = REQUESTS.lock() {
            if registry.jobs.get(&self.request_id).is_some_and(|r|Arc::ptr_eq(r,&self.request)) {
                registry.jobs.remove(&self.request_id);
            }
        }
    }
}
impl Job {
    pub fn run(self) -> Result<Value,String> {
        self.request.ensure_active()?;
        let url = format!("https://{HOST}/avatar/v2/{}?size=256",self.address);
        let result = self.request.agent.get(&url)
            .header("Accept","image/png,image/jpeg")
            .header("Accept-Encoding","identity").call();
        self.request.ensure_active()?;
        let mut response = result.map_err(|e|match e {
            Error::BadUri(ref kind) if kind == CANCELLED => CANCELLED,
            Error::BadUri(_) | Error::RequireHttpsOnly(_) | Error::Tls(_) | Error::Rustls(_) |
                Error::TlsRequired | Error::TooManyRedirects | Error::RedirectFailed => BLOCKED,
            Error::Protocol(_) | Error::LargeResponseHeader(_,_) | Error::Http(_) => INVALID,
            _ => TRANSIENT,
        })?;
        let status = response.status().as_u16();
        if (300..400).contains(&status) { return Err(BLOCKED.into()); }
        if status != 200 { return Err(if status == 429 || (500..600).contains(&status) { TRANSIENT } else { INVALID }.into()); }
        if response.headers().get("Content-Encoding").is_some_and(|v|
            !v.to_str().is_ok_and(|s|s.eq_ignore_ascii_case("identity"))) ||
            response.headers().get("Content-Length").is_some_and(|v|
                !v.to_str().ok().and_then(|s|s.parse::<usize>().ok()).is_some_and(|n|n<=MAX_BYTES)) {
            return Err(INVALID.into());
        }
        let mut body = response.body_mut().as_reader();
        let mut bytes = Vec::new();
        let mut chunk = [0u8;4096];
        loop {
            self.request.ensure_active()?;
            let read = body.read(&mut chunk);
            self.request.ensure_active()?;
            let n = read.map_err(|_|TRANSIENT)?;
            if n == 0 { break; }
            if bytes.len()+n > MAX_BYTES { return Err(INVALID.into()); }
            bytes.extend_from_slice(&chunk[..n]);
        }
        self.request.ensure_active()?;
        let mime = checked_image(&bytes)?;
        let value = json!({"mimeType":mime,"base64":STANDARD.encode(bytes)});
        self.request.ensure_active()?;
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const ADDRESS:&str = "GAXUGZINCMWFE5WPBMF4H75RYIH522TEGLZHGI7QXRDNGLEUFZJ4RWNY";
    #[test]
    fn origin_address_and_mixed_dns_fail_closed() {
        assert!(valid_address(ADDRESS));
        assert!(!valid_address(&format!("{ADDRESS}/redirect")));
        assert!(!valid_address(&ADDRESS.to_lowercase()));
        for ip in ["0.0.0.0","127.0.0.1","10.0.0.1","169.254.169.254","192.168.0.1",
            "100.64.0.1","198.18.0.1","192.0.2.1","203.0.113.1","::1","::ffff:8.8.8.8",
            "fc00::1","fe80::1","2001:db8::1","2002::1","3fff::1"] {
            assert!(!public_ip(ip.parse().unwrap()),"{ip}");
        }
        assert!(public_ip("8.8.8.8".parse().unwrap()));
        assert!(public_ip("2606:4700::1111".parse().unwrap()));
        let answers = ["8.8.8.8:443","127.0.0.1:443"].map(|v|v.parse().unwrap());
        assert!(validate_answers(answers).is_err());
        let answer = "8.8.8.8:443".parse().unwrap();
        assert_eq!(validate_answers([answer,answer]).unwrap(),vec![answer]);
    }
    fn png(width:u32,height:u32) -> Vec<u8> {
        let mut result = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(width,height).write_to(&mut result,ImageFormat::Png).unwrap();
        result.into_inner()
    }
    #[test]
    fn bounded_raster_requires_real_decode() {
        assert_eq!(checked_image(&png(256,256)).unwrap(),"image/png");
        assert!(checked_image(&png(513,1)).is_err());
        let bytes = png(256,256);
        assert!(checked_image(&bytes[..24]).is_err());
        assert!(checked_image(b"<svg/>").is_err());
        assert!(checked_image(&vec![0;MAX_BYTES+1]).is_err());
        let mut jpeg = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(256,256).write_to(&mut jpeg,ImageFormat::Jpeg).unwrap();
        assert_eq!(checked_image(&jpeg.into_inner()).unwrap(),"image/jpeg");
    }
    #[test]
    fn consent_and_cancellation_hold_capacity_until_job_exits() {
        let mut registry = Registry::default();
        assert!(registry.register("first",ADDRESS).is_err());
        registry.set_enabled(true);
        let first = registry.register("first",ADDRESS).unwrap();
        let second = registry.register("second",ADDRESS).unwrap();
        assert!(registry.register("third",ADDRESS).is_err());
        registry.set_enabled(false);
        assert_eq!(first.ensure_active(),Err(CANCELLED.into()));
        assert_eq!(second.ensure_active(),Err(CANCELLED.into()));
        registry.set_enabled(true);
        assert!(registry.register("third",ADDRESS).is_err());
        registry.jobs.remove("first");
        assert!(registry.register("third",ADDRESS).is_ok());
        assert!(first.ensure_active().is_err());
    }
}
