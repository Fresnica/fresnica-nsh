//! Pure-Rust canonical origin validator and bounded one-shot document lease table
//! (used by headless/fake transport and unit tests, mirroring TrustedWebViewBox.java).

use std::collections::HashMap;

pub const MAX_LEASES: usize = 128;
pub const MAX_MESSAGE_BYTES: usize = 65_536;

/// Canonicalizes a strict `https://host[:port]` origin (rejects non-HTTPS, userinfo, paths/queries).
pub fn canonical_https_origin(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("HTTPS://"))?;
    if rest.is_empty()
        || rest.contains('@')
        || rest.contains('/')
        || rest.contains('?')
        || rest.contains('#')
        || rest.chars().any(char::is_whitespace)
    {
        return None;
    }
    let (host, port_opt) = match rest.rsplit_once(':') {
        Some((h, p)) if !h.is_empty() && p.chars().all(|c| c.is_ascii_digit()) => {
            let port: u16 = p.parse().ok()?;
            if port == 0 {
                return None;
            }
            (h, Some(port))
        }
        Some(_) => return None,
        None => (rest, None),
    };
    if host.is_empty() || host.starts_with('.') || host.ends_with('.') || host.contains("..") {
        return None;
    }
    let lower = host.to_ascii_lowercase();
    match port_opt {
        None | Some(443) => Some(format!("https://{lower}")),
        Some(port) => Some(format!("https://{lower}:{port}")),
    }
}

#[derive(Debug, Clone)]
pub struct LeaseEntry {
    pub lease_id: String,
    pub generation: u64,
    pub origin: String,
}

#[derive(Debug)]
pub struct LeaseTable {
    pub view_id: i64,
    pub generation: u64,
    pub destroyed: bool,
    seq: u64,
    leases: HashMap<String, LeaseEntry>,
    pub delivered: Vec<(String, String)>,
}

impl LeaseTable {
    pub fn new(view_id: i64) -> Self {
        Self {
            view_id,
            generation: 1,
            destroyed: false,
            seq: 0,
            leases: HashMap::new(),
            delivered: Vec::new(),
        }
    }

    pub fn issue(&mut self, origin_raw: &str, is_main_frame: bool, data: &str) -> Option<LeaseEntry> {
        if self.destroyed || !is_main_frame || data.len() > MAX_MESSAGE_BYTES {
            return None;
        }
        let origin = canonical_https_origin(origin_raw)?;
        if self.leases.len() >= MAX_LEASES {
            return None;
        }
        self.seq += 1;
        let lease_id = format!("v{}:g{}:n{}", self.view_id, self.generation, self.seq);
        let entry = LeaseEntry {
            lease_id: lease_id.clone(),
            generation: self.generation,
            origin,
        };
        self.leases.insert(lease_id, entry.clone());
        Some(entry)
    }

    pub fn is_current(&self, lease_id: &str, expected_gen: u64, expected_origin: &str) -> bool {
        if self.destroyed || self.generation != expected_gen {
            return false;
        }
        self.leases
            .get(lease_id)
            .is_some_and(|l| l.generation == expected_gen && l.origin == expected_origin)
    }

    pub fn reply(
        &mut self,
        lease_id: &str,
        expected_gen: u64,
        expected_origin: &str,
        payload: String,
    ) -> bool {
        if self.destroyed || self.generation != expected_gen {
            return false;
        }
        let Some(entry) = self.leases.remove(lease_id) else {
            return false;
        };
        if entry.generation != expected_gen || entry.origin != expected_origin {
            return false;
        }
        self.delivered.push((entry.lease_id, payload));
        true
    }

    pub fn retire(&mut self) {
        self.leases.clear();
        self.generation += 1;
    }

    pub fn destroy(&mut self) {
        self.leases.clear();
        self.generation += 1;
        self.destroyed = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_origin_enforces_strict_https() {
        assert_eq!(canonical_https_origin("https://App.Blend.Capital:443"), Some("https://app.blend.capital".into()));
        assert_eq!(canonical_https_origin("https://example.com:8443"), Some("https://example.com:8443".into()));
        assert_eq!(canonical_https_origin("http://example.com"), None);
        assert_eq!(canonical_https_origin("file:///etc/passwd"), None);
        assert_eq!(canonical_https_origin("https://user:pass@example.com"), None);
        assert_eq!(canonical_https_origin("https://example.com/path"), None);
    }

    #[test]
    fn lease_table_enforces_main_frame_one_shot_and_retirement() {
        let mut t = LeaseTable::new(1);
        assert!(t.issue("https://app.blend.capital", false, "{}").is_none());
        assert!(t.issue("http://app.blend.capital", true, "{}").is_none());

        let l1 = t.issue("https://app.blend.capital", true, "{}").unwrap();
        assert!(t.is_current(&l1.lease_id, l1.generation, &l1.origin));
        assert!(!t.reply(&l1.lease_id, l1.generation, "https://evil.example", "ok".into()));
        // Wrong origin already consumed or rejected? Re-check: remove happened on reply; ensure fresh lease works once.
        let l2 = t.issue("https://app.blend.capital", true, "{}").unwrap();
        assert!(t.reply(&l2.lease_id, l2.generation, &l2.origin, "once".into()));
        assert!(!t.reply(&l2.lease_id, l2.generation, &l2.origin, "twice".into()));

        let l3 = t.issue("https://app.blend.capital", true, "{}").unwrap();
        t.retire();
        assert!(!t.is_current(&l3.lease_id, l3.generation, &l3.origin));
        assert!(!t.reply(&l3.lease_id, l3.generation, &l3.origin, "late".into()));
    }
}
