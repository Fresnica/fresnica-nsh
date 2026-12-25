//! Headless test fake `"nsh-trusted-webview/transport"` for `nsh test`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};

use nsh_core::{JsonValue, fake::Fake};

use crate::lease::LeaseTable;

pub(crate) const NAME: &str = "nsh-trusted-webview/transport";

static INSTALLED: RwLock<Option<FakeTransport>> = RwLock::new(None);

pub(crate) fn installed() -> Option<FakeTransport> {
    INSTALLED.read().unwrap_or_else(|e| e.into_inner()).clone()
}

#[derive(Debug)]
struct Inner {
    available: bool,
    monotonic_ms: i64,
    tables: HashMap<i64, LeaseTable>,
}

#[derive(Clone, Default)]
pub(crate) struct FakeTransport {
    inner: Arc<Mutex<Inner>>,
}

impl Default for Inner {
    fn default() -> Self {
        Self {
            available: false,
            monotonic_ms: 1000,
            tables: HashMap::new(),
        }
    }
}

impl FakeTransport {
    pub(crate) fn available(&self) -> bool {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).available
    }

    pub(crate) fn monotonic_now_ms(&self) -> i64 {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).monotonic_ms
    }

    pub(crate) fn is_lease_current(
        &self,
        view_id: i64,
        lease_id: &str,
        expected_gen: i64,
        expected_origin: &str,
    ) -> bool {
        if expected_gen < 0 {
            return false;
        }
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .tables
            .get(&view_id)
            .is_some_and(|t| t.is_current(lease_id, expected_gen as u64, expected_origin))
    }

    pub(crate) fn reply(
        &self,
        view_id: i64,
        lease_id: &str,
        expected_gen: i64,
        expected_origin: &str,
        payload: String,
    ) -> bool {
        if expected_gen < 0 {
            return false;
        }
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .tables
            .get_mut(&view_id)
            .is_some_and(|t| t.reply(lease_id, expected_gen as u64, expected_origin, payload))
    }

    pub(crate) fn retire(&self, view_id: i64) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(t) = guard.tables.get_mut(&view_id) {
            t.retire();
        }
    }
}

impl Fake for FakeTransport {
    fn install(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Inner::default();
        drop(guard);
        *INSTALLED.write().unwrap_or_else(|e| e.into_inner()) = Some(self.clone());
    }

    fn call(&self, method: &str, args: &[JsonValue]) -> Result<JsonValue, String> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        match method {
            "setAvailable" => {
                guard.available = args.first().and_then(JsonValue::as_bool).unwrap_or(false);
                Ok(JsonValue::Bool(guard.available))
            }
            "setMonotonicMs" => {
                guard.monotonic_ms = args.first().and_then(JsonValue::as_i64).unwrap_or(1000);
                Ok(JsonValue::from(guard.monotonic_ms))
            }
            "issueLease" => {
                let view_id = args.first().and_then(JsonValue::as_i64).unwrap_or(1);
                let origin = args.get(1).and_then(JsonValue::as_str).unwrap_or("");
                let is_main = args.get(2).and_then(JsonValue::as_bool).unwrap_or(false);
                let data = args.get(3).and_then(JsonValue::as_str).unwrap_or("");
                let now_ms = guard.monotonic_ms;
                let table = guard.tables.entry(view_id).or_insert_with(|| LeaseTable::new(view_id));
                match table.issue(origin, is_main, data) {
                    Some(entry) => Ok(serde_json::json!({
                        "viewId": view_id,
                        "leaseId": entry.lease_id,
                        "documentGeneration": entry.generation,
                        "origin": entry.origin,
                        "isMainFrame": true,
                        "data": data,
                        "monotonicMs": now_ms,
                    })),
                    None => Ok(JsonValue::Null),
                }
            }
            "retire" => {
                let view_id = args.first().and_then(JsonValue::as_i64).unwrap_or(1);
                if let Some(t) = guard.tables.get_mut(&view_id) {
                    t.retire();
                }
                Ok(JsonValue::Bool(true))
            }
            "destroy" => {
                let view_id = args.first().and_then(JsonValue::as_i64).unwrap_or(1);
                if let Some(t) = guard.tables.get_mut(&view_id) {
                    t.destroy();
                }
                Ok(JsonValue::Bool(true))
            }
            "delivered" => {
                let view_id = args.first().and_then(JsonValue::as_i64).unwrap_or(1);
                let list = guard
                    .tables
                    .get(&view_id)
                    .map(|t| {
                        t.delivered
                            .iter()
                            .map(|(id, p)| serde_json::json!({ "leaseId": id, "payload": p }))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                Ok(JsonValue::Array(list))
            }
            _ => Err(format!("unknown fake method: {method}")),
        }
    }
}
