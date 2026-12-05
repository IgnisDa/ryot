use std::collections::HashMap;
use std::sync::{Arc, Mutex};

pub const CODE_CACHE_BYTES: usize = 16 * 1024 * 1024;

/// V8 code caches of compiled modules, keyed by verified source SHA-256 and shared by every
/// worker of a sidecar.
pub struct CodeCache {
    capacity: usize,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    entries: HashMap<String, Cached>,
    bytes: usize,
    clock: u64,
}

struct Cached {
    data: Arc<[u8]>,
    used: u64,
}

impl CodeCache {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity,
            state: Mutex::default(),
        }
    }

    pub fn get(&self, sha256: &str) -> Option<Arc<[u8]>> {
        let mut state = self.state.lock().expect("code cache");
        state.clock += 1;
        let clock = state.clock;
        let cached = state.entries.get_mut(sha256)?;
        cached.used = clock;
        Some(cached.data.clone())
    }

    pub fn insert(&self, sha256: &str, data: &[u8]) {
        let mut state = self.state.lock().expect("code cache");
        if let Some(stale) = state.entries.remove(sha256) {
            state.bytes -= stale.data.len();
        }
        if data.len() > self.capacity {
            return;
        }
        while state.bytes + data.len() > self.capacity {
            let oldest = state
                .entries
                .iter()
                .min_by_key(|(_, cached)| cached.used)
                .map(|(key, _)| key.clone())
                .expect("cached entries cover the used bytes");
            let evicted = state.entries.remove(&oldest).expect("oldest entry");
            state.bytes -= evicted.data.len();
        }
        state.clock += 1;
        let used = state.clock;
        state.bytes += data.len();
        state.entries.insert(
            sha256.to_owned(),
            Cached {
                data: data.into(),
                used,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eviction_removes_least_recently_used_entries_within_the_byte_bound() {
        let cache = CodeCache::new(10);
        cache.insert("a", &[1; 4]);
        cache.insert("b", &[2; 4]);
        assert!(cache.get("a").is_some());
        cache.insert("c", &[3; 4]);
        assert!(cache.get("b").is_none());
        assert_eq!(cache.get("a").as_deref(), Some(&[1; 4][..]));
        assert_eq!(cache.get("c").as_deref(), Some(&[3; 4][..]));

        cache.insert("d", &[4; 10]);
        assert!(cache.get("a").is_none());
        assert!(cache.get("c").is_none());
        assert_eq!(cache.get("d").as_deref(), Some(&[4; 10][..]));
    }

    #[test]
    fn replacing_an_entry_releases_its_bytes() {
        let cache = CodeCache::new(10);
        cache.insert("a", &[1; 6]);
        cache.insert("a", &[2; 6]);
        assert_eq!(cache.get("a").as_deref(), Some(&[2; 6][..]));
        cache.insert("b", &[3; 4]);
        assert!(cache.get("a").is_some());

        cache.insert("a", &[4; 11]);
        assert!(cache.get("a").is_none());
        assert!(cache.get("b").is_some());
    }
}
