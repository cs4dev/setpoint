//! Web push: one encrypted message to each signed-in phone.

use crate::{
    config::Config,
    engine::{self, Alert},
    store::{self, Subscription},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use rocket::{futures::future::join_all, tokio::time::sleep};
use sqlx::PgPool;
use std::time::Duration;
use web_push_native::{Auth, WebPushBuilder, p256::PublicKey};

/// Browsers get their push address from one of these. Anything else is refused, so that a signed-in person
/// cannot make the server send requests to an address of their choice.
fn known_service(endpoint: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(endpoint) else { return false };
    let host = url.host_str().unwrap_or_default();
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && (host == "fcm.googleapis.com"
            || [".push.apple.com", ".push.services.mozilla.com", ".notify.windows.com"].iter().any(|end| host.ends_with(end)))
}

fn builder(s: &Subscription) -> Option<WebPushBuilder> {
    if !known_service(&s.endpoint) {
        return None;
    }
    Some(
        WebPushBuilder::new(
            s.endpoint.parse().ok()?,
            PublicKey::from_sec1_bytes(&B64.decode(&s.p256dh).ok()?).ok()?,
            Auth::try_from(B64.decode(&s.auth).ok()?.as_slice()).ok()?,
        )
        // An hour-old alert is history, not news.
        .with_valid_duration(Duration::from_secs(3600)),
    )
}

pub fn valid(s: &Subscription) -> bool {
    builder(s).is_some()
}

pub fn client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder().timeout(Duration::from_secs(10)).redirect(reqwest::redirect::Policy::none()).build()
}

pub fn message(alert: &Alert) -> String {
    serde_json::json!({
        "title": alert.title(),
        // All equipment in v1 is simulated (AC-77).
        "body": format!("Simulated. {}. {}.", engine::place(alert.unit), alert.detail()),
        "url": format!("/phone/alerts/{}", alert.id),
        "tag": format!("alert-{}", alert.id),
    })
    .to_string()
}

pub async fn send_to_all(db: &PgPool, http: &reqwest::Client, config: &Config, alerts: &[Alert]) {
    let mut tries = 0;
    let phones = loop {
        match store::subscriptions(db, &config.password_key).await {
            Ok(phones) => break phones,
            // An alert that opens while the database is away must still reach the phones.
            Err(e) if tries < 100 => log::error!("push: could not read subscriptions, trying again: {e}"),
            Err(e) => return log::error!("push: gave up reading subscriptions: {e}"),
        }
        tries += 1;
        sleep(Duration::from_secs(3)).await;
    };
    let messages: Vec<String> = alerts.iter().map(message).collect();
    join_all(phones.iter().flat_map(|phone| messages.iter().map(move |text| send(db, http, config, phone, text)))).await;
}

async fn send(db: &PgPool, http: &reqwest::Client, config: &Config, phone: &Subscription, text: &str) {
    let Some(builder) = builder(phone) else { return };
    // The contact is the site's own address, never a person's email.
    let request = match builder.with_vapid(&config.vapid, &config.public_url).build(text) {
        Ok(request) => request,
        Err(e) => return log::error!("push: could not encrypt: {e}"),
    };
    let Ok(mut request) = reqwest::Request::try_from(request) else { return };
    // The full address identifies a phone, so only the service's name goes into the log.
    request.headers_mut().insert("urgency", reqwest::header::HeaderValue::from_static("high"));
    let service = request.url().host_str().unwrap_or_default().to_owned();
    for wait in [2, 8, 0] {
        let Some(attempt) = request.try_clone() else { return };
        let answer = http.execute(attempt).await;
        let busy = answer.as_ref().map_or(true, |r| r.status().is_server_error() || r.status().as_u16() == 429);
        if busy && wait > 0 {
            sleep(Duration::from_secs(wait)).await;
            continue;
        }
        return report(db, phone, &service, answer).await;
    }
}

async fn report(db: &PgPool, phone: &Subscription, service: &str, answer: reqwest::Result<reqwest::Response>) {
    match answer {
        Ok(r) if r.status().is_success() => log::info!("push: accepted by {service}"),
        Ok(r) if matches!(r.status().as_u16(), 404 | 410) => {
            log::info!("push: {service} no longer knows a phone, removing it");
            if let Err(e) = store::remove_subscription(db, &phone.endpoint).await {
                log::error!("push: could not remove a subscription: {e}");
            }
        }
        Ok(r) => {
            let status = r.status();
            log::error!("push: {service} answered {status}: {}", r.text().await.unwrap_or_default());
        }
        Err(e) => log::error!("push: {service} could not be reached: {}", e.without_url()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::What;

    #[test]
    fn only_real_push_services_are_accepted() {
        for good in
            ["https://web.push.apple.com/abc", "https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/abc"]
        {
            assert!(known_service(good), "{good}");
        }
        for bad in [
            "http://web.push.apple.com/abc",
            "https://localhost/abc",
            "https://169.254.169.254/",
            "https://push.apple.com.evil.example/abc",
            "https://evilpush.apple.com.example/",
            "https://web.push.apple.com@evil.example/abc",
            "https://user@web.push.apple.com/abc",
            "https://web.push.apple.com:8443/abc",
            "not an address",
        ] {
            assert!(!known_service(bad), "{bad}");
        }
    }

    #[test]
    fn the_message_names_the_unit_place_reading_and_limit() {
        let alert = Alert {
            id: 7,
            unit: 9,
            what: What::Temp,
            severity: 2,
            value: 32.1,
            limit: 32.,
            opened_at: Default::default(),
            closed_at: None,
            ack: None,
        };
        let m: serde_json::Value = serde_json::from_str(&message(&alert)).unwrap();
        assert_eq!(m["title"], "Rack B-03 is too hot");
        assert_eq!(m["body"], "Simulated. Lane B, position 3. 32.1 °C, limit 32 °C.");
        assert_eq!(m["url"], "/phone/alerts/7");
    }
}
