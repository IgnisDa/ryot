use std::path::Path;

use anyhow::{Result, anyhow, bail};
use common_utils::{get_base_http_client, get_temporary_directory};
use regex::Regex;
use reqwest::header::{COOKIE, USER_AGENT};
use rustypipe::{
    cache::{CacheStorage, FileStorage},
    client::RustyPipe,
};
use serde_json::{Map, Value, json};

static AUTH_COOKIE_KEY: &str = "auth_cookie";
static MUSIC_HOME_URL: &str = "https://music.youtube.com/";
static BROWSER_USER_AGENT: &str =
    "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0";

struct SessionStorage {
    session: Value,
    cache: FileStorage,
}

impl CacheStorage for SessionStorage {
    fn read(&self) -> Option<String> {
        let mut cache = self
            .cache
            .read()
            .and_then(|data| serde_json::from_str::<Map<String, Value>>(&data).ok())
            .unwrap_or_default();
        cache.insert(AUTH_COOKIE_KEY.to_owned(), self.session.clone());
        Some(Value::Object(cache).to_string())
    }

    fn write(&self, data: &str) {
        if let Ok(mut cache) = serde_json::from_str::<Map<String, Value>>(data) {
            cache.remove(AUTH_COOKIE_KEY);
            self.cache.write(&Value::Object(cache).to_string());
        }
    }
}

fn capture<'a>(pattern: &str, page: &'a str) -> Option<&'a str> {
    let captures = Regex::new(pattern).unwrap().captures(page)?;
    captures.get(1).map(|value| value.as_str())
}

fn parse_session(page: &str, cookie: &str) -> Result<Value> {
    if capture(r#""LOGGED_IN":\s*(true)"#, page).is_none() {
        bail!(
            "Youtube Music did not accept the auth cookie. Please export a new one and update the integration."
        );
    }
    let session_index = capture(r#""SESSION_INDEX":\s*"(\d+)""#, page)
        .ok_or_else(|| anyhow!("Could not find the session index on the Youtube Music page"))?;
    let (first, second) = capture(r#""datasyncId":\s*"([\w|]+)""#, page)
        .and_then(|id| id.split_once("||"))
        .ok_or_else(|| anyhow!("Could not find the account id on the Youtube Music page"))?;
    let (channel, user) = match second {
        "" => (None, first),
        user => (Some(first), user),
    };
    Ok(json!({
        "cookie": cookie,
        "user_syncid": user,
        "channel_syncid": channel,
        "session_index": session_index,
    }))
}

// DEV: `RustyPipe::user_auth_set_cookie` validates cookies against www.youtube.com, which can
// ask for a new sign-in while Youtube Music still accepts the session. We read the session from
// Youtube Music and hand it to the client using its cache, the only other way to provide it.
pub async fn get_authenticated_client(
    auth_cookie: &str,
    timezone: &str,
    utc_offset_minutes: i16,
) -> Result<RustyPipe> {
    let cookie = auth_cookie.trim();
    let page = get_base_http_client(None)
        .get(MUSIC_HOME_URL)
        .header(COOKIE, cookie)
        .header(USER_AGENT, BROWSER_USER_AGENT)
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;
    let storage_dir = Path::new(get_temporary_directory());
    let storage = SessionStorage {
        session: parse_session(&page, cookie)?,
        cache: FileStorage::new(storage_dir.join("rustypipe_cache.json")),
    };
    let client = RustyPipe::builder()
        .storage_dir(storage_dir)
        .storage(Box::new(storage))
        .timezone(timezone, utc_offset_minutes)
        .build()?;
    Ok(client)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(logged_in: bool, datasync_id: &str) -> String {
        format!(
            r#"ytcfg.set({{"LOGGED_IN":{logged_in},"SESSION_INDEX":"1","datasyncId":"{datasync_id}"}});"#
        )
    }

    #[test]
    fn reads_the_session_of_a_primary_channel() {
        assert_eq!(
            parse_session(&page(true, "123||"), "SID=a").unwrap(),
            json!({
                "cookie": "SID=a",
                "user_syncid": "123",
                "session_index": "1",
                "channel_syncid": null,
            })
        );
    }

    #[test]
    fn reads_the_session_of_a_secondary_channel() {
        let session = parse_session(&page(true, "456||123"), "SID=a").unwrap();
        assert_eq!(session["user_syncid"], "123");
        assert_eq!(session["channel_syncid"], "456");
    }

    #[test]
    fn rejects_a_signed_out_page() {
        for page in [page(false, "123||"), String::new()] {
            let error = parse_session(&page, "SID=a").unwrap_err().to_string();
            assert!(error.contains("did not accept the auth cookie"));
            assert!(!error.contains("SID=a"));
        }
    }

    #[test]
    fn keeps_the_session_out_of_the_cache_file() {
        let path = std::env::temp_dir().join(format!("ryot-session-{}", uuid::Uuid::new_v4()));
        let storage = SessionStorage {
            cache: FileStorage::new(&path),
            session: json!({ "cookie": "SID=a" }),
        };
        storage.write(r#"{"clients":{"kept":true},"auth_cookie":{"cookie":"SID=a"}}"#);
        let written = std::fs::read_to_string(&path).unwrap();
        let read = serde_json::from_str::<Value>(&storage.read().unwrap()).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert_eq!(written, r#"{"clients":{"kept":true}}"#);
        assert_eq!(
            read,
            json!({ "clients": { "kept": true }, "auth_cookie": { "cookie": "SID=a" } })
        );
    }
}
