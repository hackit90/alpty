//! Both saved gateway metadata and ephemeral connection requests accept the
//! original single object. An array is never silently truncated or made direct.
use serde::{
    de::{value::MapAccessDeserializer, Error, MapAccess, SeqAccess, Visitor},
    Deserialize, Deserializer, Serialize, Serializer,
};
use std::{fmt, marker::PhantomData};

const MAX_HOPS: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct JumpRoute<T>(pub(super) Vec<T>);

impl<T> JumpRoute<T> {
    pub(crate) fn iter(&self) -> std::slice::Iter<'_, T> {
        self.0.iter()
    }

    pub(crate) fn iter_mut(&mut self) -> std::slice::IterMut<'_, T> {
        self.0.iter_mut()
    }
}

impl<T: Serialize> Serialize for JumpRoute<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self.0.as_slice() {
            [one] => one.serialize(serializer),
            many => many.serialize(serializer),
        }
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for JumpRoute<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ReadRoute<T>(PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for ReadRoute<T> {
            type Value = JumpRoute<T>;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(crate::ui_text(
                    "one to five SSH jump hosts",
                    "ein bis fünf SSH Jump Hosts",
                ))
            }

            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                let hop = T::deserialize(MapAccessDeserializer::new(map))?;
                Ok(JumpRoute(vec![hop]))
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let mut hops = Vec::new();
                while let Some(hop) = seq.next_element()? {
                    if hops.len() == MAX_HOPS {
                        return Err(Error::invalid_length(MAX_HOPS + 1, &self));
                    }
                    hops.push(hop);
                }
                if hops.is_empty() {
                    return Err(Error::invalid_length(0, &self));
                }
                Ok(JumpRoute(hops))
            }
        }
        deserializer.deserialize_any(ReadRoute(PhantomData))
    }
}

// Reject duplicate endpoint keys, independent of the account used to
// access each one. These keys use the same IP normalization as known hosts.
pub(super) fn check_hops<'a>(
    target: &str,
    hops: impl Iterator<Item = anyhow::Result<(&'a str, u16)>>,
) -> anyhow::Result<()> {
    use anyhow::Context;
    let mut seen = std::collections::HashSet::from([target.to_string()]);
    for (index, hop) in hops.enumerate() {
        let number = index + 1;
        let label = crate::ui_text("Jump host", "Jump Host");
        let (host, port) = hop.with_context(|| format!("{label} {number}"))?;
        if !seen.insert(super::trust::endpoint(host, port)) {
            let message = crate::ui_text(
                "Each address and port must appear only once in the SSH route.",
                "Jede Kombination aus Adresse und Port darf nur einmal in der SSH-Route vorkommen.",
            );
            anyhow::bail!("{label} {number} · {message}");
        }
    }
    Ok(())
}

impl crate::SessionProfile {
    // Validate before saving/importing; a broken field in a legacy profile
    // should not make the whole existing session list unreadable.
    pub(crate) fn validate_route(&self) -> Result<(), String> {
        use crate::{ui_text, SessionKind};
        if self.keepalive_secs.is_some_and(|n| n > 300)
            || self.retry_secs.is_some_and(|n| !(1..=60).contains(&n))
        {
            return Err(ui_text(
                "Invalid SSH timing settings.",
                "Ungültige SSH-Zeitintervalle.",
            )
            .into());
        }
        let Some(route) = &self.gateway else {
            return Ok(());
        };
        let (target, port, username) = match &self.session {
            SessionKind::Ssh {
                host,
                port,
                username,
                ..
            }
            | SessionKind::Sftp {
                host,
                port,
                username,
                ..
            }
            | SessionKind::X11 {
                host,
                port,
                username,
                ..
            } => (host, *port, username),
            _ => {
                return Err(ui_text(
                    "SSH jump hosts require SSH, SFTP or X11.",
                    "SSH Jump Hosts erfordern SSH, SFTP oder X11.",
                )
                .into())
            }
        };
        let host = super::handshake::validate(target, port, username).map_err(|e| e.to_string())?;
        let key = super::trust::endpoint(host, port);
        check_hops(
            &key,
            route.0.iter().map(|hop| {
                if !matches!(hop.auth_kind.as_str(), "password" | "agent" | "vault") {
                    anyhow::bail!(ui_text(
                        "Unsupported authentication method.",
                        "Nicht unterstützte Anmeldemethode."
                    ));
                }
                let valid = super::handshake::validate(&hop.host, hop.port, &hop.username)?;
                Ok((valid, hop.port))
            }),
        )
        .map_err(|e| format!("{e:#}"))
    }
}

#[cfg(test)]
mod tests {
    use crate::SessionProfile;
    use serde_json::json;

    #[test]
    fn profiles_reject_direct_fallback_and_ambiguous_routes() {
        let gateway = json!({"host":"edge.test","port":22,"username":"edge","auth_kind":"agent"});
        let mut profile = json!({
            "id":"legacy", "name":"Engineering", "icon_nr":0, "tags":[],
            "session":{"type":"ssh","host":"2001:db8::1","port":22,"username":"alex","auth_kind":"password"},
            "gateway":gateway
        });
        let parsed: SessionProfile = serde_json::from_value(profile.clone()).unwrap();
        assert!(parsed.validate_route().is_ok());
        assert_eq!(
            serde_json::to_value(parsed).unwrap()["gateway"]["host"],
            "edge.test"
        );
        let second =
            json!({"host":"lab.test","port":2222,"username":"admin","auth_kind":"password"});
        profile["gateway"] = json!([gateway, second]);
        let parsed: SessionProfile = serde_json::from_value(profile.clone()).unwrap();
        assert!(parsed.validate_route().is_ok());
        for (field, value) in [
            ("host", json!("invalid host")),
            ("port", json!(0)),
            ("username", json!("")),
            ("auth_kind", json!("unsafe")),
            ("host", json!("EDGE.test")),
            ("host", json!("[2001:0db8::1]")),
        ] {
            let mut invalid = profile.clone();
            invalid["gateway"][1]["port"] = json!(22);
            invalid["gateway"][1][field] = value;
            let parsed: SessionProfile = serde_json::from_value(invalid).unwrap();
            assert!(parsed.validate_route().is_err());
        }
        profile["session"] = json!({"type":"local_shell"});
        let invalid: SessionProfile = serde_json::from_value(profile.clone()).unwrap();
        assert!(invalid.validate_route().is_err());
        profile["gateway"] = json!([]);
        assert!(serde_json::from_value::<SessionProfile>(profile).is_err());
    }
}
