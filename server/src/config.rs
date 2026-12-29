//! Everything that differs between machines comes from environment variables (AC-73).

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use sha2::{Digest, Sha256};
use web_push_native::jwt_simple::algorithms::{ECDSAP256PublicKeyLike, ES256KeyPair};

pub struct Config {
    pub database_url: String,
    /// The address people open, for example https://setpoint.example.com
    pub public_url: String,
    pub bind: std::net::IpAddr,
    pub port: u16,
    pub timezone: String,
    pub web_dist: std::path::PathBuf,
    pub password_hash: String,
    /// Changes with the site password, which signs every session out.
    pub password_key: Vec<u8>,
    pub vapid: ES256KeyPair,
    /// Without a key for the AI service, alerts get no suggestions and everything else works.
    pub ai: bool,
}

impl Config {
    pub fn from_env() -> Result<Config, String> {
        let get = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
        let need = |name: &str| get(name).ok_or_else(|| format!("{name} is not set. See .env.example."));

        let public_url = need("PUBLIC_URL")?.trim_end_matches('/').to_owned();
        if !public_url.starts_with("https://") && !public_url.starts_with("http://localhost") {
            return Err("PUBLIC_URL must start with https:// (or http://localhost for development).".into());
        }
        let password_hash = need("SITE_PASSWORD_HASH")?;
        argon2::password_hash::phc::PasswordHash::new(&password_hash)
            .map_err(|_| "SITE_PASSWORD_HASH is not a password hash. Run scripts/set-password.sh.")?;
        let vapid = B64
            .decode(need("VAPID_PRIVATE_KEY")?)
            .ok()
            .and_then(|bytes| ES256KeyPair::from_bytes(&bytes).ok())
            .ok_or("VAPID_PRIVATE_KEY is not valid. Run scripts/init.sh.")?;

        Ok(Config {
            database_url: need("DATABASE_URL")?,
            public_url,
            bind: get("BIND").unwrap_or("127.0.0.1".into()).parse().map_err(|_| "BIND is not an IP address.")?,
            port: need("PORT")?.parse().map_err(|_| "PORT is not a port number.")?,
            timezone: need("SITE_TIMEZONE")?,
            web_dist: need("WEB_DIST")?.into(),
            password_key: Sha256::digest(password_hash.as_bytes()).to_vec(),
            password_hash,
            vapid,
            // The AI library reads the key itself.
            ai: get("ANTHROPIC_API_KEY").is_some(),
        })
    }

    pub fn secure_cookies(&self) -> bool {
        self.public_url.starts_with("https://")
    }

    pub fn vapid_public_key(&self) -> String {
        B64.encode(self.vapid.public_key().public_key().to_bytes_uncompressed())
    }
}

pub fn new_vapid_key() -> String {
    B64.encode(ES256KeyPair::generate().to_bytes())
}
