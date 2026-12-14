//! JSON shapes shared by the two web providers.
//!
//! DuckDuckGo (`search.rs` / `fetch.rs`) and Ollama's hosted API
//! (`ollama_search.rs`) must produce an identical tool contract, because the
//! renderer parses one shape regardless of which provider answered. Defining it
//! once is what keeps that true; the tests below pin the field names, since a
//! rename would break `ToolActivity` silently.

use serde::Serialize;

#[derive(Debug, Serialize)]
pub(crate) struct SearchResult {
    pub(crate) title: String,
    pub(crate) url: String,
    pub(crate) snippet: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct FetchResult {
    #[serde(rename = "httpStatus")]
    pub(crate) http_status: u16,
    pub(crate) title: String,
    pub(crate) url: String,
    pub(crate) content: String,
    pub(crate) links: Vec<Link>,
}

#[derive(Debug, Serialize)]
pub(crate) struct Link {
    pub(crate) text: String,
    pub(crate) url: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_result_serializes_the_frontend_contract() {
        let json = serde_json::to_value(SearchResult {
            title: "t".into(),
            url: "u".into(),
            snippet: "s".into(),
        })
        .unwrap();

        assert_eq!(
            json,
            serde_json::json!({ "title": "t", "url": "u", "snippet": "s" })
        );
    }

    #[test]
    fn fetch_result_keeps_the_camel_cased_status_field() {
        let json = serde_json::to_value(FetchResult {
            http_status: 200,
            title: "t".into(),
            url: "u".into(),
            content: "c".into(),
            links: vec![Link {
                text: "l".into(),
                url: "lu".into(),
            }],
        })
        .unwrap();

        // `extractHttpStatus` in ToolActivity reads `httpStatus`, not `http_status`.
        assert_eq!(json["httpStatus"], 200);
        assert!(json.get("http_status").is_none());
        assert_eq!(
            json["links"][0],
            serde_json::json!({ "text": "l", "url": "lu" })
        );
    }
}
