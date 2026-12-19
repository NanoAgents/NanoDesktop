//! Serde mirror of `contracts/nano-account-v1.ts` (WebView <-> host).
//!
//! The account-owned documents are closed: unknown fields and values are
//! rejected. Nested server documents (`entitlements`, `usage`,
//! `capabilities`) keep the tolerance of [`crate::wire`].

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::error::NanoError;
use crate::wire::{
    NanoCapabilitiesV1, NanoEntitlementsV1, NanoModeIdV1, NanoUsageV1, NanoWorkspaceRoleV1,
};

/// `NANO_ACCOUNT_PROTOCOL`.
pub const NANO_ACCOUNT_PROTOCOL: u8 = 1;
/// `NANO_ACCOUNT_EVENT_V1`: the event that carries every published status.
pub const NANO_ACCOUNT_EVENT_V1: &str = "piui://nano-account-v1";
/// `NANO_HARNESS`.
pub const NANO_HARNESS: &str = "nano";
/// `NANO_MODEL_PROVIDER`.
pub const NANO_MODEL_PROVIDER: &str = "nano";

/// The literal `protocol: 1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct NanoAccountProtocolV1;

impl TryFrom<u8> for NanoAccountProtocolV1 {
    type Error = String;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        if value == NANO_ACCOUNT_PROTOCOL {
            Ok(Self)
        } else {
            Err(format!("unsupported Nano account protocol {value}"))
        }
    }
}

impl From<NanoAccountProtocolV1> for u8 {
    fn from(_: NanoAccountProtocolV1) -> Self {
        NANO_ACCOUNT_PROTOCOL
    }
}

/// `NANO_BUSINESS_PROTOCOL` of `contracts/nano-business-v1.ts`.
pub const NANO_BUSINESS_PROTOCOL: u8 = 3;

/// The literal `businessProtocol: 3`: business protocol 3 binds every scope of
/// the business and work-text commands to `businessCustodyStamp`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub struct NanoBusinessProtocolV3;

impl TryFrom<u8> for NanoBusinessProtocolV3 {
    type Error = String;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        if value == NANO_BUSINESS_PROTOCOL {
            Ok(Self)
        } else {
            Err(format!("unsupported Nano business protocol {value}"))
        }
    }
}

impl From<NanoBusinessProtocolV3> for u8 {
    fn from(_: NanoBusinessProtocolV3) -> Self {
        NANO_BUSINESS_PROTOCOL
    }
}

/// `NanoAccountStateV1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NanoAccountStateV1 {
    SignedOut,
    SigningIn,
    SignedIn,
    Expired,
    Unsupported,
    Offline,
}

/// `NanoCredentialStoreV1`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NanoCredentialStoreV1 {
    Os,
    Memory,
}

/// `NanoLinkV1`: pages of the Nano site opened in the system browser.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NanoLinkV1 {
    Billing,
    Devices,
    Signup,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoServerInfoV1 {
    pub origin: String,
    pub development: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoAccountUserV1 {
    pub display_name: String,
    pub email: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoAccountDeviceV1 {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoAccountWorkspaceV1 {
    /// Native context imports bind to the active profile from /me.
    /// Do not project this field into the account IPC contract.
    #[serde(skip)]
    pub profile_id: Option<String>,
    pub id: String,
    pub name: String,
    pub role: NanoWorkspaceRoleV1,
}

/// `NanoAccountStatusV1`: everything the WebView may know about the account.
/// It never contains a token, code, verifier or relay key.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoAccountStatusV1 {
    pub protocol: NanoAccountProtocolV1,
    /// Increases with every change the host publishes.
    pub revision: u64,
    pub state: NanoAccountStateV1,
    pub server: NanoServerInfoV1,
    pub user: Option<NanoAccountUserV1>,
    pub device: Option<NanoAccountDeviceV1>,
    pub workspaces: Vec<NanoAccountWorkspaceV1>,
    pub selected_workspace_id: Option<String>,
    pub entitlements: Option<NanoEntitlementsV1>,
    pub usage: Option<NanoUsageV1>,
    pub capabilities: Option<NanoCapabilitiesV1>,
    pub credential_store: Option<NanoCredentialStoreV1>,
    pub busy: bool,
    pub last_error: Option<NanoError>,
    /// `NANO_BUSINESS_PROTOCOL`, present exactly when `business_custody_stamp`
    /// is. The WebView calls business commands only for its own protocol, so a
    /// host of another version is recognised before any request. Local IPC
    /// only, like the stamp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub business_protocol: Option<NanoBusinessProtocolV3>,
    /// Opaque host-issued stamp of the active business ownership boundary.
    /// Local IPC only; never persisted, logged or forwarded over the network.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub business_custody_stamp: Option<String>,
}

impl fmt::Debug for NanoAccountStatusV1 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("NanoAccountStatusV1")
            .field("protocol", &self.protocol)
            .field("revision", &self.revision)
            .field("state", &self.state)
            .field("server", &self.server)
            .field("user", &self.user)
            .field("device", &self.device)
            .field("workspaces", &self.workspaces)
            .field("selected_workspace_id", &self.selected_workspace_id)
            .field("entitlements", &self.entitlements)
            .field("usage", &self.usage)
            .field("capabilities", &self.capabilities)
            .field("credential_store", &self.credential_store)
            .field("busy", &self.busy)
            .field("last_error", &self.last_error)
            .field("business_protocol", &self.business_protocol)
            .field(
                "business_custody_stamp",
                &self.business_custody_stamp.as_ref().map(|_| "<redacted>"),
            )
            .finish()
    }
}

impl NanoAccountStatusV1 {
    /// The status a remote viewer receives: without the local-IPC-only
    /// business protocol and custody stamp. Every other field is unchanged.
    pub fn strip_local_custody(&mut self) {
        self.business_protocol = None;
        self.business_custody_stamp = None;
    }

    /// `nanoModeAvailable`: whether a mode can start a turn now.
    pub fn mode_available(&self, mode: NanoModeIdV1) -> bool {
        self.state == NanoAccountStateV1::SignedIn
            && self
                .entitlements
                .as_ref()
                .is_some_and(|e| e.mode_available(mode))
    }
}

/// `NanoAccountEventV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum NanoAccountEventV1 {
    Status { status: NanoAccountStatusV1 },
}

/// `NanoSelectWorkspaceRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoSelectWorkspaceRequestV1 {
    pub workspace_id: String,
}

/// `NanoOpenLinkRequestV1`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NanoOpenLinkRequestV1 {
    pub link: NanoLinkV1,
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::wire::tests::ts_union;
    use serde_json::Value;

    const ACCOUNT_FIXTURES: &str = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../contracts/fixtures/nano-account-v1.json"
    ));
    const ACCOUNT_CONTRACT: &str = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../contracts/nano-account-v1.ts"
    ));

    fn fixtures() -> serde_json::Map<String, Value> {
        let all: Value = serde_json::from_str(ACCOUNT_FIXTURES).expect("fixture json");
        let mut map = all.as_object().cloned().expect("object");
        map.remove("$comment");
        map
    }

    #[test]
    fn every_status_fixture_round_trips() {
        let all = fixtures();
        assert_eq!(all.len(), 5);
        for (key, value) in all {
            let status: NanoAccountStatusV1 = serde_json::from_value(value.clone()).expect(&key);
            assert_eq!(
                serde_json::to_value(&status).expect("serialize"),
                value,
                "{key}"
            );
        }
    }

    #[test]
    fn closed_values_are_rejected() {
        let base = fixtures()["signedOut"].clone();

        let mut bad = base.clone();
        bad["protocol"] = Value::from(2);
        assert!(serde_json::from_value::<NanoAccountStatusV1>(bad).is_err());

        let mut bad = base.clone();
        bad["state"] = Value::from("paused");
        assert!(serde_json::from_value::<NanoAccountStatusV1>(bad).is_err());

        let mut bad = base.clone();
        bad["lastError"] = Value::from("teapot");
        assert!(serde_json::from_value::<NanoAccountStatusV1>(bad).is_err());

        let mut bad = base.clone();
        bad["credentialStore"] = Value::from("file");
        assert!(serde_json::from_value::<NanoAccountStatusV1>(bad).is_err());

        let mut bad = base;
        bad["accessToken"] = Value::from("x");
        assert!(serde_json::from_value::<NanoAccountStatusV1>(bad).is_err());

        let mut stamped: NanoAccountStatusV1 =
            serde_json::from_value(fixtures()["signedIn"].clone()).expect("signedIn");
        let stamp = "AbCdEfGhIjKlMnOpQrStUv".to_owned();
        stamped.business_protocol = Some(NanoBusinessProtocolV3);
        stamped.business_custody_stamp = Some(stamp.clone());
        assert!(!format!("{stamped:?}").contains(&stamp));
        let json = serde_json::to_value(&stamped).expect("json");
        assert_eq!(json["businessCustodyStamp"], Value::from(stamp));
        assert_eq!(
            json["businessProtocol"],
            Value::from(NANO_BUSINESS_PROTOCOL)
        );
        // Only business protocol 3 is this host's; another version does not decode.
        let mut other = json;
        other["businessProtocol"] = Value::from(2);
        assert!(serde_json::from_value::<NanoAccountStatusV1>(other).is_err());
        // A remote viewer sees neither local-IPC-only field.
        stamped.strip_local_custody();
        let remote = serde_json::to_value(&stamped).expect("json");
        assert!(remote.get("businessCustodyStamp").is_none());
        assert!(remote.get("businessProtocol").is_none());
        assert_eq!(remote, fixtures()["signedIn"]);
    }

    #[test]
    fn requests_reject_unknown_fields() {
        let ok: NanoSelectWorkspaceRequestV1 =
            serde_json::from_value(serde_json::json!({ "workspaceId": "ws" })).expect("ok");
        assert_eq!(ok.workspace_id, "ws");
        assert!(
            serde_json::from_value::<NanoSelectWorkspaceRequestV1>(
                serde_json::json!({ "workspaceId": "ws", "extra": 1 })
            )
            .is_err()
        );
        let link: NanoOpenLinkRequestV1 =
            serde_json::from_value(serde_json::json!({ "link": "billing" })).expect("link");
        assert_eq!(link.link, NanoLinkV1::Billing);
        assert!(
            serde_json::from_value::<NanoOpenLinkRequestV1>(serde_json::json!({ "link": "cloud" }))
                .is_err()
        );
    }

    #[test]
    fn event_is_tagged_status() {
        let status: NanoAccountStatusV1 =
            serde_json::from_value(fixtures()["signedIn"].clone()).expect("status");
        let event = serde_json::to_value(NanoAccountEventV1::Status {
            status: status.clone(),
        })
        .expect("event");
        assert_eq!(event["type"], "status");
        assert!(status.mode_available(NanoModeIdV1::Fast));
        assert!(!status.mode_available(NanoModeIdV1::Smart));
    }

    #[test]
    fn closed_unions_match_the_typescript_contract() {
        let states: Vec<String> = [
            NanoAccountStateV1::SignedOut,
            NanoAccountStateV1::SigningIn,
            NanoAccountStateV1::SignedIn,
            NanoAccountStateV1::Expired,
            NanoAccountStateV1::Unsupported,
            NanoAccountStateV1::Offline,
        ]
        .iter()
        .map(|state| {
            serde_json::to_value(state)
                .expect("state")
                .as_str()
                .expect("str")
                .to_owned()
        })
        .collect();
        assert_eq!(states, ts_union(ACCOUNT_CONTRACT, "NanoAccountStateV1"));

        let links: Vec<String> = [NanoLinkV1::Billing, NanoLinkV1::Devices, NanoLinkV1::Signup]
            .iter()
            .map(|link| {
                serde_json::to_value(link)
                    .expect("link")
                    .as_str()
                    .expect("str")
                    .to_owned()
            })
            .collect();
        assert_eq!(links, ts_union(ACCOUNT_CONTRACT, "NanoLinkV1"));
    }
}
